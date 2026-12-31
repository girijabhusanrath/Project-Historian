import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { z } from 'zod';

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24-hour time)');
const colourSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a six-digit hex colour');
const cellSchema = z.object({
  row: z.number().int().min(1).max(1_048_576),
  column: z.number().int().min(1).max(16_384)
});
const styleSchema = z
  .object({
    fontSize: z.number().min(6).max(72).optional(),
    bold: z.boolean().optional(),
    fontColor: colourSchema.optional(),
    backgroundColor: colourSchema.optional(),
    border: z.enum(['none', 'thin', 'medium', 'thick', 'double']).optional(),
    horizontalAlignment: z.enum(['left', 'center', 'right']).optional(),
    wrapText: z.boolean().optional(),
    numberFormat: z.string().min(1).max(100).optional()
  })
  .default({});

const rangeSchema = z.object({ from: cellSchema, to: cellSchema });
const WEEKDAY_INDEX = Object.freeze({
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 7
});

function timeToMinutes(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function endOffsetMinutes(startMinutes, endMinutes, endBoundary) {
  let value = endMinutes - startMinutes;
  if (endBoundary === 'inclusiveMinute') value += 1;
  while (value <= 0) value += 24 * 60;
  return value;
}

function configuredDurationHours(period) {
  const start = timeToMinutes(period.startTime);
  const end = timeToMinutes(period.endTime);
  if (period.type === 'weekly') {
    let total =
      (WEEKDAY_INDEX[period.endDay] - WEEKDAY_INDEX[period.startDay]) * 24 * 60 + end - start;
    if (period.endBoundary === 'inclusiveMinute') total += 1;
    while (total <= 0) total += 7 * 24 * 60;
    return total / 60;
  }
  return endOffsetMinutes(start, end, period.endBoundary) / 60;
}

function isMonthlyEndBoundary(period) {
  const expectedEndTime = period.startTime === '00:00' ? '23:59' : null;
  if (period.startTime === '00:00') {
    const expectedEndDay = period.startDayOfMonth === 1 ? 'lastDay' : period.startDayOfMonth - 1;
    return (
      period.endDayOfMonth === expectedEndDay &&
      period.endTime === expectedEndTime &&
      period.endBoundary === 'inclusiveMinute'
    );
  }
  return (
    period.endDayOfMonth === period.startDayOfMonth &&
    period.endTime === period.startTime &&
    period.endBoundary === 'exclusive'
  );
}

function columnName(column) {
  let current = column;
  let result = '';
  while (current > 0) {
    const remainder = (current - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    current = Math.floor((current - 1) / 26);
  }
  return result;
}

function samplingKey(parameter) {
  return parameter.sampling.type === 'entire' ? 'entire' : `custom:${parameter.sampling.interval}`;
}

function formulaReferences(formula) {
  return [...formula.matchAll(/(?:^|[^A-Z0-9])([A-Z]{1,3}[1-9]\d*)/gi)].map((match) =>
    match[1].toUpperCase()
  );
}

const headingSchema = z.object({
  textTemplate: z.string().min(1).max(2_000),
  range: rangeSchema,
  style: styleSchema
});
const staticCellSchema = z.object({
  range: rangeSchema,
  value: z
    .union([z.string().max(2_000), z.number().finite()])
    .nullable()
    .default(null),
  style: styleSchema
});
const columnWidthSchema = z.object({
  column: z.number().int().min(1).max(16_384),
  width: z.number().min(0.1).max(255)
});

const samplingSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('entire') }),
  z.object({
    type: z.literal('custom'),
    interval: z.string().regex(/^[1-9]\d{0,5} (second|minute|hour|day)s?$/)
  })
]);
const countConditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.enum(['lt', 'lte', 'eq', 'gte', 'gt']), value: z.number().finite() }),
  z.object({
    type: z.literal('between'),
    minimum: z.number().finite(),
    maximum: z.number().finite(),
    inclusive: z.boolean().default(true)
  })
]);
const operationSchema = z.object({
  type: z.enum([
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
  ]),
  countCondition: countConditionSchema.default({ type: 'none' })
});
const arithmeticSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({
    type: z.enum(['add', 'subtract', 'multiply', 'divide']),
    operand: z.discriminatedUnion('type', [
      z.object({ type: z.literal('number'), value: z.number().finite() }),
      z.object({ type: z.literal('earlierOutput'), outputId: z.string().min(1).max(100) }),
      z.object({ type: z.literal('cell'), reference: z.string().regex(/^[A-Z]+[1-9]\d*$/) })
    ])
  })
]);
const outputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cell'), labelCell: cellSchema, valueCell: cellSchema }),
  z.object({
    type: z.literal('table'),
    startCell: cellSchema,
    includeHeaders: z.boolean().default(true),
    valueHeader: z.string().min(1).max(300).default('Value'),
    maximumRows: z.number().int().min(1).max(1_000_000)
  })
]);
const parameterSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,99}$/),
  deviceNodeId: z.number().int().positive(),
  parameterName: z.string().min(1).max(300),
  sampling: samplingSchema,
  operation: operationSchema,
  arithmetic: arithmeticSchema.default({ type: 'none' }),
  output: outputSchema,
  labelStyle: styleSchema,
  valueStyle: styleSchema
});
const formulaCellSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,99}$/),
  label: z.string().min(1).max(300),
  labelCell: cellSchema,
  valueCell: cellSchema,
  formula: z.string().regex(/^=/, 'Excel formulas must start with =').optional(),
  labelStyle: styleSchema,
  valueStyle: styleSchema
});

const triggerSchema = z.object({ afterPeriodEndMinutes: z.number().int().min(0).max(1_440) });
const endBoundarySchema = z.enum(['exclusive', 'inclusiveMinute']).default('exclusive');
const shiftPeriodSchema = z.object({
  type: z.literal('shift'),
  shiftCode: z.enum(['A', 'B', 'C']),
  startTime: timeSchema,
  endTime: timeSchema,
  endBoundary: endBoundarySchema,
  durationHours: z.literal(8)
});
const dailyPeriodSchema = z.object({
  type: z.literal('daily'),
  startTime: timeSchema,
  endTime: timeSchema,
  endBoundary: endBoundarySchema
});
const weeklyPeriodSchema = z.object({
  type: z.literal('weekly'),
  startDay: z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
  startTime: timeSchema,
  endDay: z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
  endTime: timeSchema,
  endBoundary: endBoundarySchema
});
const monthlyPeriodSchema = z.object({
  type: z.literal('monthly'),
  startDayOfMonth: z.number().int().min(1).max(28),
  startTime: timeSchema,
  endDayOfMonth: z.union([z.number().int().min(1).max(28), z.literal('lastDay')]),
  endTime: timeSchema,
  endBoundary: endBoundarySchema
});
const quarterlyPeriodSchema = z.object({
  type: z.literal('quarterly'),
  startMonth: z.number().int().min(1).max(12),
  startDayOfMonth: z.number().int().min(1).max(28),
  startTime: timeSchema,
  endDayOfMonth: z.union([z.number().int().min(1).max(28), z.literal('lastDay')]),
  endTime: timeSchema,
  endBoundary: endBoundarySchema
});

export const scheduledReportSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{2,99}$/),
    version: z.number().int().positive(),
    enabled: z.boolean().default(true),
    reportName: z.string().min(1).max(300),
    timezone: z.literal('Asia/Kolkata'),
    plantName: z.string().min(1).max(200),
    period: z.discriminatedUnion('type', [
      shiftPeriodSchema,
      dailyPeriodSchema,
      weeklyPeriodSchema,
      monthlyPeriodSchema,
      quarterlyPeriodSchema
    ]),
    trigger: triggerSchema,
    workbook: z.object({
      fileNameTemplate: z
        .string()
        .regex(/^[A-Za-z0-9_ .{}-]+\.xlsx$/)
        .refine(
          (value) =>
            value.includes('{{periodStartCompact}}') || value.includes('{{periodEndCompact}}'),
          'Filename must contain {{periodStartCompact}} or {{periodEndCompact}}.'
        ),
      sheetName: z.string().min(1).max(31),
      headings: z.array(headingSchema).max(100).default([]),
      staticCells: z.array(staticCellSchema).max(1_000).default([]),
      columnWidths: z.array(columnWidthSchema).max(16_384).default([])
    }),
    parameters: z.array(parameterSchema).min(1).max(500),
    derivedCells: z.array(formulaCellSchema).max(500).default([]),
    email: z.object({
      to: z.array(z.string().email()).min(1).max(100),
      cc: z.array(z.string().email()).max(100).default([]),
      subjectTemplate: z.string().min(1).max(500),
      bodyTemplate: z.string().min(1).max(10_000)
    })
  })
  .superRefine((report, context) => {
    const seen = new Set();
    const derivedIds = new Set();
    const configuredColumns = new Set();
    const occupiedCells = new Map();
    const occupy = (cell, description, path) => {
      const key = `${cell.row}:${cell.column}`;
      if (occupiedCells.has(key)) {
        context.addIssue({
          code: 'custom',
          path,
          message: `${description} overlaps ${occupiedCells.get(key)} at row ${cell.row}, column ${cell.column}.`
        });
      } else {
        occupiedCells.set(key, description);
      }
    };
    const occupancyRange = (range, description, path) => {
      for (let row = range.from.row; row <= range.to.row; row += 1) {
        for (let column = range.from.column; column <= range.to.column; column += 1) {
          occupy({ row, column }, description, path);
        }
      }
    };
    for (const [index, heading] of report.workbook.headings.entries()) {
      if (
        heading.range.to.row < heading.range.from.row ||
        heading.range.to.column < heading.range.from.column
      ) {
        context.addIssue({
          code: 'custom',
          path: ['workbook', 'headings', index, 'range'],
          message: 'Heading range end must follow its start.'
        });
      } else {
        occupancyRange(heading.range, `heading ${index + 1}`, [
          'workbook',
          'headings',
          index,
          'range'
        ]);
      }
    }
    for (const [index, staticCell] of report.workbook.staticCells.entries()) {
      if (
        staticCell.range.to.row < staticCell.range.from.row ||
        staticCell.range.to.column < staticCell.range.from.column
      ) {
        context.addIssue({
          code: 'custom',
          path: ['workbook', 'staticCells', index, 'range'],
          message: 'Static cell range end must follow its start.'
        });
      } else {
        occupancyRange(staticCell.range, `static cell ${index + 1}`, [
          'workbook',
          'staticCells',
          index,
          'range'
        ]);
      }
    }
    for (const [index, column] of report.workbook.columnWidths.entries()) {
      if (configuredColumns.has(column.column)) {
        context.addIssue({
          code: 'custom',
          path: ['workbook', 'columnWidths', index, 'column'],
          message: 'Each column can have only one configured width.'
        });
      }
      configuredColumns.add(column.column);
    }
    report.parameters.forEach((parameter, index) => {
      if (seen.has(parameter.id)) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'id'],
          message: 'Duplicate parameter ID.'
        });
      }
      seen.add(parameter.id);
      if (parameter.sampling.type === 'custom' && parameter.output.type === 'cell') {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'output'],
          message: 'Custom sampling produces multiple values and requires a table output.'
        });
      }
      if (parameter.output.type === 'cell') {
        occupy(parameter.output.labelCell, `parameter ${parameter.id} label`, [
          'parameters',
          index,
          'output',
          'labelCell'
        ]);
        occupy(parameter.output.valueCell, `parameter ${parameter.id} value`, [
          'parameters',
          index,
          'output',
          'valueCell'
        ]);
      } else {
        const headerRows = parameter.output.includeHeaders ? 1 : 0;
        for (let row = 0; row < parameter.output.maximumRows + headerRows; row += 1) {
          occupy(
            {
              row: parameter.output.startCell.row + row,
              column: parameter.output.startCell.column
            },
            `parameter ${parameter.id} table`,
            ['parameters', index, 'output']
          );
          occupy(
            {
              row: parameter.output.startCell.row + row,
              column: parameter.output.startCell.column + 1
            },
            `parameter ${parameter.id} table`,
            ['parameters', index, 'output']
          );
        }
      }
      if (
        parameter.operation.type !== 'count' &&
        parameter.operation.countCondition.type !== 'none'
      ) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'operation'],
          message: 'Count conditions require the count operation.'
        });
      }
      if (
        parameter.operation.countCondition.type === 'between' &&
        parameter.operation.countCondition.minimum > parameter.operation.countCondition.maximum
      ) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'operation'],
          message: 'Between minimum cannot exceed maximum.'
        });
      }
      if (
        parameter.arithmetic.type !== 'none' &&
        parameter.arithmetic.operand.type === 'earlierOutput'
      ) {
        const earlier = report.parameters
          .slice(0, index)
          .find((item) => item.id === parameter.arithmetic.operand.outputId);
        if (!earlier) {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'arithmetic'],
            message: 'Earlier output must refer to a preceding parameter.'
          });
        } else if (samplingKey(earlier) !== samplingKey(parameter)) {
          context.addIssue({
            code: 'custom',
            path: ['parameters', index, 'arithmetic'],
            message: 'Arithmetic with an earlier output requires identical sampling settings.'
          });
        }
      }
    });
    const derivedByCell = new Map(
      report.derivedCells.map((item) => [
        `${columnName(item.valueCell.column)}${item.valueCell.row}`,
        item
      ])
    );
    for (const [index, derived] of report.derivedCells.entries()) {
      if (derivedIds.has(derived.id)) {
        context.addIssue({
          code: 'custom',
          path: ['derivedCells', index, 'id'],
          message: 'Duplicate derived cell ID.'
        });
      }
      derivedIds.add(derived.id);
      occupy(derived.labelCell, `derived ${derived.id} label`, [
        'derivedCells',
        index,
        'labelCell'
      ]);
      occupy(derived.valueCell, `derived ${derived.id} value`, [
        'derivedCells',
        index,
        'valueCell'
      ]);
      const target = `${columnName(derived.valueCell.column)}${derived.valueCell.row}`;
      const references = formulaReferences(derived.formula ?? '');
      if (references.includes(target)) {
        context.addIssue({
          code: 'custom',
          path: ['derivedCells', index, 'formula'],
          message: 'A derived formula cannot reference its own value cell.'
        });
      }
    }
    const visiting = new Set();
    const visited = new Set();
    const hasCircularReference = (cell) => {
      if (visiting.has(cell)) return true;
      if (visited.has(cell)) return false;
      visiting.add(cell);
      for (const reference of formulaReferences(derivedByCell.get(cell)?.formula ?? '')) {
        if (derivedByCell.has(reference) && hasCircularReference(reference)) return true;
      }
      visiting.delete(cell);
      visited.add(cell);
      return false;
    };
    for (const [cell, derived] of derivedByCell) {
      if (hasCircularReference(cell)) {
        context.addIssue({
          code: 'custom',
          path: ['derivedCells'],
          message: `Derived formula ${derived.id} is part of a circular formula reference.`
        });
        break;
      }
    }
    const duration = configuredDurationHours(report.period);
    const required =
      report.period.type === 'shift'
        ? 8
        : report.period.type === 'daily'
          ? 24
          : report.period.type === 'weekly'
            ? 168
            : null;
    if (required !== null && duration !== required) {
      context.addIssue({
        code: 'custom',
        path: ['period'],
        message: `${report.period.type} start/end settings must define exactly ${required} hours.`
      });
    }
    if (
      (report.period.type === 'monthly' || report.period.type === 'quarterly') &&
      !isMonthlyEndBoundary(report.period)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['period'],
        message:
          'Calendar-report end day/time must be the instant immediately before the next configured start day/time.'
      });
    }
  });

export async function loadScheduledReports(directory) {
  const absoluteDirectory = resolve(directory);
  const names = (await readdir(absoluteDirectory)).filter(
    (name) => extname(name).toLowerCase() === '.json'
  );
  const reports = [];
  const ids = new Set();
  for (const name of names.sort()) {
    const sourcePath = join(absoluteDirectory, name);
    const parsed = JSON.parse(await readFile(sourcePath, 'utf8'));
    const report = scheduledReportSchema.parse(parsed);
    if (ids.has(report.id))
      throw new Error(`Duplicate report ID ${report.id} in ${basename(sourcePath)}`);
    ids.add(report.id);
    reports.push({ ...report, sourcePath });
  }
  return reports;
}
