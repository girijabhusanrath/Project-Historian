import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { queryReportMetrics } from '@historian/reporting/query-v2';
import { buildReportWorkbookV2 } from '@historian/reporting/workbook-v2';
import { ExecutionRepository } from '../repositories/execution-repository.js';
import { REPORT_TOPICS } from '../lib/topics.js';

function formatOutputName(pattern, values) {
  return pattern.replace(/\{\{([^}]+)}}/g, (token, key) => {
    if (!(key in values)) throw new Error(`Unknown output filename token ${token}.`);
    return String(values[key]);
  });
}

function outputLocation(config, run) {
  const period = {
    start: DateTime.fromJSDate(run.period_start, { zone: 'utc' }).setZone(run.config_snapshot.trigger.timezone),
    endExclusive: DateTime.fromJSDate(run.period_end_exclusive, { zone: 'utc' }).setZone(run.config_snapshot.trigger.timezone)
  };
  period.displayEnd = period.endExclusive.minus({ seconds: 1 });
  const fileName = formatOutputName(run.config_snapshot.output.filename, {
    'report.id': run.report_id,
    'period.startCompact': period.start.toFormat('yyyyLLdd-HHmmss'),
    'period.endCompact': period.displayEnd.toFormat('yyyyLLdd-HHmmss'),
    'run.id': run.run_id
  });
  if (basename(fileName) !== fileName) throw new Error('Output filename must not contain path separators.');
  const directory = resolve(config.REPORT_OUTPUT_DIRECTORY, run.config_snapshot.output.directory);
  if (directory !== config.REPORT_OUTPUT_DIRECTORY && !directory.startsWith(`${config.REPORT_OUTPUT_DIRECTORY}${sep}`)) {
    throw new Error('Output directory escapes REPORT_OUTPUT_DIRECTORY.');
  }
  return { period, fileName, path: resolve(directory, fileName) };
}

export class ReportWorkerService {
  constructor({ pool, consumer, config, logger }) {
    this.pool = pool;
    this.consumer = consumer;
    this.config = config;
    this.logger = logger;
    this.repository = new ExecutionRepository(pool, config.REPORT_FAILURE_NOTIFY_TO);
  }

  async process(message) {
    const event = JSON.parse(message.value.toString());
    if (!event.runId) throw new Error('REPORT_REQUESTED event is missing runId.');
    const run = await this.repository.claimRun(event.runId);
    if (!run) return;
    const heartbeat = setInterval(() => {
      this.repository.heartbeatRun(run.run_id).catch((error) => this.logger.error({ err: error, runId: run.run_id }, 'Report worker lease heartbeat failed'));
    }, 60_000);
    heartbeat.unref();
    try {
      const report = run.config_snapshot;
      const period = {
        start: DateTime.fromJSDate(run.period_start, { zone: 'utc' }).setZone(report.trigger.timezone),
        endExclusive: DateTime.fromJSDate(run.period_end_exclusive, { zone: 'utc' }).setZone(report.trigger.timezone)
      };
      period.displayEnd = period.endExclusive.minus({ seconds: 1 });
      const values = await queryReportMetrics(this.pool, report, period, { maxRows: this.config.REPORT_MAX_ROWS });
      const { path, fileName } = outputLocation(this.config, run);
      await mkdir(dirname(path), { recursive: true });
      try {
        const existing = await stat(path);
        if (existing.size > 0) {
          await this.repository.completeRun(run.run_id, { path, name: fileName, size: existing.size });
          return;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const bytes = await buildReportWorkbookV2({
        report,
        reportData: values,
        period,
        runId: run.run_id,
        fileName,
        templateRoot: this.config.REPORT_TEMPLATE_DIRECTORY,
        trigger: run.trigger_detail
      });
      const temporaryPath = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, bytes, { flag: 'wx' });
      await rename(temporaryPath, path);
      const details = await stat(path);
      await this.repository.completeRun(run.run_id, { path, name: fileName, size: details.size });
      this.logger.info({ runId: run.run_id, reportId: run.report_id, fileName }, 'Report workbook generated');
    } catch (error) {
      const attempt = Number(run.attempt_count);
      const retryDelay = this.config.REPORT_RETRY_DELAYS_MINUTES[attempt - 1];
      const retryAt = attempt <= this.config.REPORT_MAX_RETRIES && retryDelay !== undefined
        ? new Date(Date.now() + retryDelay * 60_000)
        : null;
      await this.repository.failRun(run.run_id, error, retryAt);
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async start() {
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: REPORT_TOPICS.reportRequested, fromBeginning: true });
    await this.consumer.run({
      eachMessage: async ({ message }) => {
        try {
          await this.process(message);
        } catch (error) {
          this.logger.error({ err: error }, 'Report request processing failed');
          throw error;
        }
      }
    });
  }

  async stop() {
    await this.consumer.disconnect();
  }
}
