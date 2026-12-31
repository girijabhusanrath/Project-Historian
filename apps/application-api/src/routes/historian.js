import { z } from 'zod';
import {
  assertPlantAccess,
  parseRequest,
  requireSession,
  sampleIntervalSchema
} from './helpers.js';
import { sendCsv, sendXlsx } from '../services/export-service.js';
import { AppError, ForbiddenError } from '@historian/shared';

const seriesSchema = z
  .object({
    plantNames: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
    parameterIds: z.array(z.coerce.number().int().positive()).max(50_000).default([]),
    startTime: z.string().datetime({ offset: true }),
    endTime: z.string().datetime({ offset: true }),
    sampleInterval: sampleIntervalSchema.default('raw')
  })
  .refine((value) => new Date(value.startTime) < new Date(value.endTime), {
    message: 'startTime must be before endTime.'
  });

const reportSchema = z
  .object({
    plantName: z.string().trim().min(1).max(200),
    parameterIds: z.array(z.coerce.number().int().positive()).max(50_000).default([]),
    startTime: z.string().datetime({ offset: true }),
    endTime: z.string().datetime({ offset: true }),
    sampleInterval: sampleIntervalSchema.default('raw')
  })
  .refine((value) => new Date(value.startTime) < new Date(value.endTime), {
    message: 'startTime must be before endTime.'
  });

const exportSchema = z.object({ format: z.enum(['csv', 'xlsx']) });

const CUSTOM_OPERATIONS = [
  'none',
  'sum',
  'average',
  'latest',
  'oldest',
  'minimum',
  'maximum',
  'variance',
  'standardDeviation',
  'count',
  'derivative',
  'difference'
];

const customParameterSchema = z.object({
  definitionId: z.string().trim().min(1).max(100),
  parameterId: z.coerce.number().int().positive(),
  exportColumnName: z.string().trim().min(1).max(300),
  sampleInterval: sampleIntervalSchema.default('raw'),
  operation: z.enum(CUSTOM_OPERATIONS).default('sum'),
  comparisonOperator: z.enum(['none', 'lt', 'lte', 'eq', 'gte', 'gt']).default('none'),
  comparisonValue: z.coerce.number().finite().optional(),
  arithmeticOperator: z.enum(['none', 'add', 'subtract', 'multiply', 'divide']).default('none'),
  operandType: z.enum(['constant', 'parameter']).optional(),
  operandValue: z.coerce.number().finite().optional(),
  operandDefinitionId: z.string().trim().min(1).max(100).optional()
});

const customReportSchema = z
  .object({
    plantName: z.string().trim().min(1).max(200),
    startTime: z.string().datetime({ offset: true }),
    endTime: z.string().datetime({ offset: true }),
    parameters: z.array(customParameterSchema).min(1).max(100)
  })
  .refine((value) => new Date(value.startTime) < new Date(value.endTime), {
    message: 'startTime must be before endTime.'
  })
  .superRefine((value, context) => {
    const seenDefinitions = new Set();
    value.parameters.forEach((parameter, index) => {
      if (seenDefinitions.has(parameter.definitionId)) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'definitionId'],
          message: 'Each custom report operation must have a unique identity.'
        });
      }
      seenDefinitions.add(parameter.definitionId);
      const duplicateExportName = value.parameters
        .slice(0, index)
        .some(
          (item) =>
            item.exportColumnName.toLocaleLowerCase('en-US') ===
            parameter.exportColumnName.toLocaleLowerCase('en-US')
        );
      if (duplicateExportName) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'exportColumnName'],
          message: 'Each export column name must be unique within this report.'
        });
      }
      if (parameter.comparisonOperator !== 'none') {
        if (parameter.operation !== 'count') {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'operation'],
            message: 'A threshold comparison is supported only for count operations.'
          });
        }
        if (parameter.comparisonValue === undefined) {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'comparisonValue'],
            message: 'A numeric reference value is required for a threshold comparison.'
          });
        }
      }
      if (parameter.operation === 'none' && parameter.sampleInterval !== 'raw') {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'sampleInterval'],
          message: 'N/A data operation returns raw readings and requires the Raw interval.'
        });
      }
      if (parameter.arithmeticOperator === 'none') return;
      if (!parameter.operandType) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'operandType'],
          message: 'Choose a constant or an earlier parameter output.'
        });
      }
      if (parameter.operandType === 'constant' && parameter.operandValue === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'operandValue'],
          message: 'A numeric constant is required.'
        });
      }
      if (parameter.operandType === 'parameter') {
        const preceding = value.parameters
          .slice(0, index)
          .find((item) => item.definitionId === parameter.operandDefinitionId);
        if (!preceding) {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'operandDefinitionId'],
            message: 'Choose an earlier custom operation output.'
          });
        } else if (preceding.sampleInterval !== parameter.sampleInterval) {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'sampleInterval'],
            message: 'Parameters combined arithmetically must use the same sampling interval.'
          });
        }
      }
    });
  });

const savedCustomReportSchema = z.intersection(
  z.object({ reportName: z.string().trim().min(1).max(300) }),
  customReportSchema
);
const customReportIdSchema = z.object({ id: z.coerce.number().int().positive() });

const EXPORT_COLUMNS = [
  { key: 'sampleTime', header: 'Sample Time', width: 28 },
  { key: 'observedAt', header: 'Observed At', width: 28 },
  { key: 'plantName', header: 'Plant', width: 18 },
  { key: 'deviceName', header: 'Device', width: 22 },
  { key: 'paramName', header: 'Parameter', width: 30 },
  { key: 'unit', header: 'Unit', width: 12 },
  { key: 'value', header: 'Value', width: 18 }
];

function exportRows(rows) {
  return rows.map((row) => ({
    ...row,
    sampleTime: new Date(row.sampleTime).toISOString(),
    observedAt: new Date(row.observedAt).toISOString()
  }));
}

function customValue(left, operator, right) {
  if (left === null || left === undefined || right === null || right === undefined) return null;
  if (operator === 'add') return left + right;
  if (operator === 'subtract') return left - right;
  if (operator === 'multiply') return left * right;
  if (operator === 'divide') return right === 0 ? null : left / right;
  return left;
}

async function assertCustomReportParameters(catalogRepository, input) {
  const metadata = await catalogRepository.listParametersByIds(
    input.plantName,
    [...new Set(input.parameters.map((parameter) => parameter.parameterId))]
  );
  if (metadata.length !== new Set(input.parameters.map((parameter) => parameter.parameterId)).size) {
    throw new AppError('One or more selected parameters do not belong to the selected plant.', {
      statusCode: 400,
      code: 'INVALID_CUSTOM_REPORT_PARAMETER'
    });
  }
  return metadata;
}

async function queryCustomReport({ historianRepository, catalogRepository, input, maxRows }) {
  const metadata = await assertCustomReportParameters(catalogRepository, input);
  const metadataById = new Map(metadata.map((parameter) => [parameter.id, parameter]));
  const outputMaps = new Map();
  const rowMap = new Map();
  let truncated = false;
  const groups = new Map();
  for (const definition of input.parameters) {
    const groupKey = `${definition.parameterId}\u001f${definition.sampleInterval}`;
    const group = groups.get(groupKey) ?? { parameterId: definition.parameterId, sampleInterval: definition.sampleInterval, definitions: [] };
    group.definitions.push(definition);
    groups.set(groupKey, group);
  }
  const groupedResults = await Promise.all(
    [...groups.values()].map(async (group) => ({
      group,
      source: await historianRepository.queryCustomParameterOperations({
        plantName: input.plantName,
        parameterId: group.parameterId,
        startTime: input.startTime,
        endTime: input.endTime,
        sampleInterval: group.sampleInterval,
        definitions: group.definitions,
        maxRows
      })
    }))
  );
  const sourceRowsByDefinition = new Map();
  for (const { group, source } of groupedResults) {
    truncated ||= source.truncated;
    group.definitions.forEach((definition, definitionIndex) => {
      sourceRowsByDefinition.set(
        definition.definitionId,
        source.rows.map((row) => ({ sampleTime: row.sampleTime, value: row.values[definitionIndex] }))
      );
    });
  }

  const columns = [];
  for (const [index, definition] of input.parameters.entries()) {
    const key = `operation_${index + 1}`;
    const values = new Map();
    const operandValues =
      definition.operandType === 'parameter'
        ? outputMaps.get(definition.operandDefinitionId)
        : null;
    for (const sourceRow of sourceRowsByDefinition.get(definition.definitionId) ?? []) {
      const sampleTime = new Date(sourceRow.sampleTime).toISOString();
      const value =
        definition.arithmeticOperator === 'none'
          ? sourceRow.value
          : customValue(
              sourceRow.value,
              definition.arithmeticOperator,
              definition.operandType === 'constant'
                ? definition.operandValue
                : operandValues?.get(sampleTime)
            );
      values.set(sampleTime, value);
      const row = rowMap.get(sampleTime) ?? { sampleTime };
      row[key] = value;
      rowMap.set(sampleTime, row);
    }
    outputMaps.set(definition.definitionId, values);
    const parameter = metadataById.get(definition.parameterId);
    columns.push({
      key,
      header: definition.exportColumnName,
      unit: definition.operation === 'count' ? 'count' : parameter.unit,
      parameterId: definition.parameterId,
      definitionId: definition.definitionId,
      index
    });
  }
  return {
    columns,
    rows: [...rowMap.values()].sort((left, right) =>
      left.sampleTime.localeCompare(right.sampleTime)
    ),
    truncated
  };
}

async function querySeries(repository, input, maxRows) {
  return repository.querySeries({ ...input, maxRows });
}

async function sendSeriesExport(reply, input, repository, config, prefix) {
  const { format } = input;
  const result = await querySeries(repository, input, config.EXPORT_MAX_ROWS);
  const rows = exportRows(result.rows);
  const safeStamp = new Date().toISOString().replaceAll(':', '-');
  const fileName = `${prefix}-${safeStamp}`;
  if (format === 'csv') return sendCsv(reply, fileName, EXPORT_COLUMNS, rows);
  return sendXlsx(reply, fileName, prefix, EXPORT_COLUMNS, rows);
}

export async function registerHistorianRoutes(
  app,
  { historianRepository, catalogRepository, customReportRepository, sessionService, config }
) {
  app.post('/api/v1/trends/query', async (request) => {
    const session = await requireSession(request, sessionService);
    const input = parseRequest(seriesSchema, request.body);
    assertPlantAccess(sessionService, session, input.plantNames);
    return querySeries(historianRepository, input, config.QUERY_MAX_ROWS);
  });

  app.post('/api/v1/reports/query', async (request) => {
    const session = await requireSession(request, sessionService);
    const input = parseRequest(reportSchema, request.body);
    sessionService.assertPlantAccess(session, input.plantName);
    return querySeries(
      historianRepository,
      { ...input, plantNames: [input.plantName] },
      config.QUERY_MAX_ROWS
    );
  });

  app.post('/api/v1/exports/trends', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    sessionService.assertDownloadAccess(session);
    const input = {
      ...parseRequest(seriesSchema, request.body),
      ...parseRequest(exportSchema, request.body)
    };
    assertPlantAccess(sessionService, session, input.plantNames);
    return sendSeriesExport(reply, input, historianRepository, config, 'historical-trend');
  });

  app.post('/api/v1/exports/reports', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    sessionService.assertDownloadAccess(session);
    const input = {
      ...parseRequest(reportSchema, request.body),
      ...parseRequest(exportSchema, request.body)
    };
    sessionService.assertPlantAccess(session, input.plantName);
    return sendSeriesExport(
      reply,
      { ...input, plantNames: [input.plantName] },
      historianRepository,
      config,
      'plant-report'
    );
  });

  app.post('/api/v1/custom-reports/query', async (request) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can build custom reports.');
    const input = parseRequest(customReportSchema, request.body);
    sessionService.assertPlantAccess(session, input.plantName);
    return queryCustomReport({
      historianRepository,
      catalogRepository,
      input,
      maxRows: config.QUERY_MAX_ROWS
    });
  });

  app.get('/api/v1/custom-reports', async (request) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can access custom reports.');
    const reports = await customReportRepository.listForOwner(session.userName);
    return {
      reports: reports.filter((report) => session.accessTabs.includes(report.plantName))
    };
  });

  app.get('/api/v1/custom-reports/:id', async (request) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can access custom reports.');
    const { id } = parseRequest(customReportIdSchema, request.params);
    const report = await customReportRepository.getForOwner(id, session.userName);
    if (!report) {
      throw new AppError('Saved custom report was not found.', {
        statusCode: 404,
        code: 'CUSTOM_REPORT_NOT_FOUND'
      });
    }
    sessionService.assertPlantAccess(session, report.plantName);
    return { report };
  });

  app.post('/api/v1/custom-reports', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can save custom reports.');
    const input = parseRequest(savedCustomReportSchema, request.body);
    sessionService.assertPlantAccess(session, input.plantName);
    await assertCustomReportParameters(catalogRepository, input);
    const result = await customReportRepository.create({
      ownerUserName: session.userName,
      reportName: input.reportName,
      plantName: input.plantName,
      parameters: input.parameters
    });
    if (result.conflict) {
      throw new AppError('You already have a saved custom report with this name.', {
        statusCode: 409,
        code: 'CUSTOM_REPORT_NAME_EXISTS'
      });
    }
    if (result.plantMissing) {
      throw new AppError('The selected plant no longer exists.', {
        statusCode: 400,
        code: 'PLANT_NOT_FOUND'
      });
    }
    return reply.code(201).send(result);
  });

  app.put('/api/v1/custom-reports/:id', async (request) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can update custom reports.');
    const { id } = parseRequest(customReportIdSchema, request.params);
    const input = parseRequest(savedCustomReportSchema, request.body);
    sessionService.assertPlantAccess(session, input.plantName);
    await assertCustomReportParameters(catalogRepository, input);
    const result = await customReportRepository.update({
      id,
      ownerUserName: session.userName,
      reportName: input.reportName,
      plantName: input.plantName,
      parameters: input.parameters
    });
    if (!result) {
      throw new AppError('Saved custom report was not found.', {
        statusCode: 404,
        code: 'CUSTOM_REPORT_NOT_FOUND'
      });
    }
    if (result.conflict) {
      throw new AppError('You already have a saved custom report with this name.', {
        statusCode: 409,
        code: 'CUSTOM_REPORT_NAME_EXISTS'
      });
    }
    if (result.plantMissing) {
      throw new AppError('The selected plant no longer exists.', {
        statusCode: 400,
        code: 'PLANT_NOT_FOUND'
      });
    }
    return result;
  });

  app.post('/api/v1/exports/custom-reports', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    if (session.role !== 'admin')
      throw new ForbiddenError('Only administrators can export custom reports.');
    sessionService.assertDownloadAccess(session);
    const input = {
      ...parseRequest(customReportSchema, request.body),
      ...parseRequest(exportSchema, request.body)
    };
    sessionService.assertPlantAccess(session, input.plantName);
    const result = await queryCustomReport({
      historianRepository,
      catalogRepository,
      input,
      maxRows: config.EXPORT_MAX_ROWS
    });
    const columns = [
      { key: 'sampleTime', header: 'Sample Time', width: 28 },
      ...result.columns.map((column) => ({ key: column.key, header: column.header, width: 24 }))
    ];
    const safeStamp = new Date().toISOString().replaceAll(':', '-');
    if (input.format === 'csv')
      return sendCsv(reply, `custom-report-${safeStamp}`, columns, result.rows);
    return sendXlsx(reply, `custom-report-${safeStamp}`, 'Custom report', columns, result.rows);
  });
}
