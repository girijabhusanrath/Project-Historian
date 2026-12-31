import { createHash } from 'node:crypto';
import { access, mkdir, readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { getCellByCoord } from '@office-kit/xlsx/worksheet';
import { fromFile } from '@office-kit/xlsx/node';
import { loadWorkbook } from '@office-kit/xlsx/io';
import {
  discoverReportConfigurationFiles,
  hashReportConfiguration,
  resolveUnderRoot,
  validateReportConfiguration
} from '@historian/reporting/config-v2';
import { ReportRegistryRepository } from '../repositories/registry-repository.js';

function errorList(error) {
  if (Array.isArray(error.validationErrors)) return error.validationErrors;
  return [{ path: '/', message: error.message }];
}

function targetKey(target) {
  return `${target.sheet}!${target.cell}`;
}

export class ConfigurationRegistryService {
  constructor({ pool, config, logger }) {
    this.pool = pool;
    this.config = config;
    this.logger = logger;
    this.repository = new ReportRegistryRepository(pool);
    this.timer = null;
    this.running = false;
  }

  async validateHistorianNodes(report) {
    const ids = [...new Set(report.nodes.map((node) => node.deviceNodeId))];
    const { rows } = await this.pool.query(
      `SELECT id FROM device_node WHERE id = ANY($1::bigint[])`,
      [ids]
    );
    const found = new Set(rows.map((row) => Number(row.id)));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw new Error(`Unknown deviceNodeId values: ${missing.join(', ')}`);
  }

  async validateTemplate(report) {
    if (report.report.generationModel !== 'EXCEL_TEMPLATE') return { path: null, hash: null };
    const templatePath = resolveUnderRoot(this.config.REPORT_TEMPLATE_DIRECTORY, report.template.file);
    await access(templatePath);
    const bytes = await readFile(templatePath);
    const workbook = await loadWorkbook(fromFile(templatePath));
    const sheetNames = workbook.sheets.map((entry) => entry.sheet.title);
    if (sheetNames.some((name) => name.toLowerCase() === '__report_chart_data')) {
      throw new Error('The template uses the reserved __report_chart_data sheet name.');
    }
    const missingSheets = report.template.validation.requiredSheets.filter(
      (name) => !sheetNames.includes(name)
    );
    if (missingSheets.length) throw new Error(`Template is missing sheets: ${missingSheets.join(', ')}`);

    const requiredCellKeys = new Set(
      report.template.validation.requiredCells.map((item) => targetKey(item))
    );
    const outputTargets = [];
    for (const [key, target] of Object.entries(report.workbook.metadata)) {
      outputTargets.push({ ...target, label: `metadata ${key}` });
    }
    for (const mapping of report.workbook.mappings ?? []) outputTargets.push({ ...mapping.target, label: 'workbook mapping' });
    for (const formula of report.workbook.formulas ?? []) {
      outputTargets.push({ sheet: formula.sheet, cell: formula.labelCell, label: `formula ${formula.id} label` });
      outputTargets.push({ sheet: formula.sheet, cell: formula.valueCell, label: `formula ${formula.id} value` });
    }
    for (const metric of report.metrics) {
      outputTargets.push(metric.output.type === 'CELL'
        ? { sheet: metric.output.sheet, cell: metric.output.labelCell, label: `metric ${metric.id} label` }
        : { sheet: metric.output.sheet, cell: metric.output.startCell, label: `metric ${metric.id} table` });
      if (metric.output.type === 'CELL') outputTargets.push({ sheet: metric.output.sheet, cell: metric.output.valueCell, label: `metric ${metric.id} value` });
    }
    for (const calculation of report.calculations) {
      if (!calculation.output) continue;
      outputTargets.push(calculation.output.type === 'CELL'
        ? { sheet: calculation.output.sheet, cell: calculation.output.labelCell, label: `calculation ${calculation.id} label` }
        : { sheet: calculation.output.sheet, cell: calculation.output.startCell, label: `calculation ${calculation.id} table` });
      if (calculation.output.type === 'CELL') outputTargets.push({ sheet: calculation.output.sheet, cell: calculation.output.valueCell, label: `calculation ${calculation.id} value` });
    }
    for (const target of outputTargets) {
      if (!requiredCellKeys.has(targetKey(target))) {
        throw new Error(`Template validation must require ${target.label} cell ${targetKey(target)}.`);
      }
    }
    for (const required of report.template.validation.requiredCells) {
      const sheet = workbook.sheets.find((entry) => entry.sheet.title === required.sheet)?.sheet;
      if (!sheet) throw new Error(`Required cell refers to missing template sheet ${required.sheet}.`);
      const cell = getCellByCoord(sheet, required.cell);
      if (!cell) throw new Error(`Template required cell ${targetKey(required)} could not be resolved.`);
    }
    for (const chart of report.workbook.charts) {
      if (!sheetNames.includes(chart.sheet)) throw new Error(`Chart ${chart.id} refers to missing sheet ${chart.sheet}.`);
    }
    return {
      path: templatePath,
      hash: createHash('sha256').update(bytes).digest('hex')
    };
  }

  async validateWorkbookAssets(report) {
    if (report.report.generationModel !== 'JSON_WORKBOOK') return;
    for (const [sheetIndex, sheet] of (report.workbook.sheets ?? []).entries()) {
      for (const [imageIndex, image] of (sheet.images ?? []).entries()) {
        if (typeof image.file !== 'string' || typeof image.anchor !== 'string') {
          throw new Error(`Workbook image ${sheetIndex}/${imageIndex} requires file and anchor properties.`);
        }
        const imagePath = resolveUnderRoot(this.config.REPORT_TEMPLATE_DIRECTORY, image.file);
        await access(imagePath);
      }
    }
  }

  async scanOnce() {
    if (this.running) return;
    this.running = true;
    try {
      const files = await discoverReportConfigurationFiles(this.config.REPORT_CONFIG_DIRECTORY);
      const presentPaths = [];
      const parsed = [];
      const counts = new Map();
      for (const sourcePath of files) {
        presentPaths.push(sourcePath);
        try {
          const data = JSON.parse(await readFile(sourcePath, 'utf8'));
          const reportId = data?.report?.id;
          if (typeof reportId === 'string') counts.set(reportId, (counts.get(reportId) ?? 0) + 1);
          parsed.push({ sourcePath, data, reportId });
        } catch (error) {
          await this.repository.recordValidation({
            sourcePath,
            status: 'INVALID',
            errors: [{ path: '/', message: error.message }]
          });
          this.logger.error({ err: error, sourcePath }, 'Report configuration JSON could not be parsed');
        }
      }

      for (const candidate of parsed) {
        const { sourcePath, data, reportId } = candidate;
        const shape = validateReportConfiguration(data);
        const fileHash = hashReportConfiguration(data);
        if (!shape.valid) {
          await this.repository.recordValidation({
            reportId,
            sourcePath,
            fileHash,
            status: 'INVALID',
            errors: shape.errors
          });
          this.logger.error({ reportId, sourcePath, errors: shape.errors }, 'Report configuration failed validation');
          continue;
        }
        if (counts.get(data.report.id) > 1) {
          const errors = [{ path: '/report/id', message: `Duplicate report ID ${data.report.id} exists in the configuration directory.` }];
          await this.repository.recordValidation({ reportId, sourcePath, fileHash, status: 'INVALID', errors });
          this.logger.error({ reportId, sourcePath }, 'Duplicate report ID prevents activation');
          continue;
        }

        try {
          await this.validateHistorianNodes(data);
          await this.validateWorkbookAssets(data);
          const template = await this.validateTemplate(data);
          const configHash = hashReportConfiguration(data);
          const activation = await this.repository.activate({
            config: data,
            sourcePath,
            configHash,
            templatePath: template.path,
            templateHash: template.hash
          });
          await this.repository.recordValidation({
            reportId: data.report.id,
            sourcePath,
            fileHash,
            status: 'VALID'
          });
          this.logger.info(
            { reportId: data.report.id, version: activation.version, changed: activation.changed },
            'Report configuration validated and registered'
          );
        } catch (error) {
          const errors = errorList(error);
          await this.repository.recordValidation({
            reportId: data.report.id,
            sourcePath,
            fileHash,
            status: 'INVALID',
            errors
          });
          this.logger.error({ err: error, reportId: data.report.id }, 'Report configuration was not activated');
        }
      }

      await this.repository.markRemovedExcept(presentPaths);
      this.logger.info({ files: files.length }, 'Report configuration reconciliation completed');
    } finally {
      this.running = false;
    }
  }

  async start() {
    await mkdir(this.config.REPORT_CONFIG_DIRECTORY, { recursive: true });
    await mkdir(this.config.REPORT_TEMPLATE_DIRECTORY, { recursive: true });
    await mkdir(this.config.REPORT_OUTPUT_DIRECTORY, { recursive: true });
    await this.scanOnce();
    this.timer = setInterval(() => {
      this.scanOnce().catch((error) => this.logger.error({ err: error }, 'Configuration scan failed'));
    }, this.config.REPORT_CONFIG_RECONCILIATION_SECONDS * 1000);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
