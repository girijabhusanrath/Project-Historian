import process from 'node:process';
import { DateTime } from 'luxon';
import pino from 'pino';
import { KAFKA_TOPICS } from '@historian/shared/contracts';
import { ScheduledReportExecutionRepository } from '@historian/reporting/execution-repository';
import { loadScheduledReports } from '@historian/reporting/config';
import { latestDuePeriod, nextPeriodStart, periodFromStart } from '@historian/reporting/periods';
import { loadConfig } from './config.js';
import { createPostgresPool, createProducer } from './lib.js';

function snapshot(report) {
  const definition = { ...report };
  delete definition.sourcePath;
  return definition;
}

export async function buildScheduler(environment = process.env) {
  const config = loadConfig(environment);
  const logger = pino({ level: config.LOG_LEVEL });
  const pool = createPostgresPool(config);
  const repository = new ScheduledReportExecutionRepository(pool);
  const producer = createProducer(config, logger);
  let timer;
  let running = false;

  async function publishPendingJobs() {
    for (const job of await repository.listPendingOutbox()) {
      await producer.send({
        topic: KAFKA_TOPICS.REPORT_JOBS,
        acks: -1,
        messages: [
          {
            key: String(job.executionId),
            value: JSON.stringify({
              schemaVersion: 1,
              executionId: job.executionId,
              attemptNumber: job.attemptNumber
            })
          }
        ]
      });
      await repository.markOutboxPublished(job.id);
      logger.info(
        { executionId: job.executionId, attemptNumber: job.attemptNumber },
        'Published scheduled report job'
      );
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const reports = await loadScheduledReports(config.REPORT_CONFIG_DIRECTORY);
      for (const report of reports.filter((item) => item.enabled)) {
        await repository.assertReportNodesBelongToPlant(report);
        const latestDue = latestDuePeriod(report);
        const latestStart = await repository.latestScheduledPeriodStart(report.id);
        let start = latestStart
          ? nextPeriodStart(
              report,
              DateTime.fromISO(latestStart, { setZone: true }).setZone(report.timezone)
            )
          : latestDue.start;
        let created = 0;
        while (start <= latestDue.start && created < config.REPORT_SCHEDULER_MAX_BACKFILL_PERIODS) {
          const period = periodFromStart(report, start);
          const executionId = await repository.claimScheduledExecution({
            report,
            period,
            configSnapshot: snapshot(report)
          });
          if (executionId) {
            created += 1;
            logger.info(
              {
                reportId: report.id,
                executionId,
                start: period.start.toISO(),
                end: period.end.toISO()
              },
              'Scheduled report execution created'
            );
          }
          start = nextPeriodStart(report, start);
        }
        if (start <= latestDue.start) {
          logger.warn(
            { reportId: report.id, maximum: config.REPORT_SCHEDULER_MAX_BACKFILL_PERIODS },
            'Scheduled-report backlog remains; next poll will continue it'
          );
        }
      }
      await publishPendingJobs();
    } catch (error) {
      logger.error({ err: error }, 'Scheduled report tick failed');
    } finally {
      running = false;
    }
  }

  async function logDeliverySchedule() {
    const reports = await loadScheduledReports(config.REPORT_CONFIG_DIRECTORY);
    const now = DateTime.now();
    for (const report of reports.filter((item) => item.enabled)) {
      const latestDue = latestDuePeriod(report, now.setZone(report.timezone));
      const next = periodFromStart(report, nextPeriodStart(report, latestDue.start));
      logger.info(
        {
          reportId: report.id,
          reportName: report.reportName,
          timezone: report.timezone,
          latestDuePeriod: {
            start: latestDue.start.toISO(),
            end: latestDue.end.toISO(),
            sendAt: latestDue.triggerAt.toISO()
          },
          nextScheduledPeriod: {
            start: next.start.toISO(),
            end: next.end.toISO(),
            sendAt: next.triggerAt.toISO()
          }
        },
        'Scheduled report delivery preview'
      );
    }
  }

  return {
    async start() {
      await pool.query('SELECT 1');
      await producer.connect();
      await logDeliverySchedule();
      await tick();
      timer = setInterval(tick, config.REPORT_SCHEDULER_POLL_SECONDS * 1_000);
      timer.unref();
      logger.info({ configDirectory: config.REPORT_CONFIG_DIRECTORY }, 'Report scheduler started');
    },
    async stop() {
      if (timer) clearInterval(timer);
      await producer.disconnect();
      await pool.end();
    }
  };
}

async function main() {
  const service = await buildScheduler();
  const shutdown = async (signal) => {
    await service.stop().catch(() => {});
    process.exit(signal ? 0 : 1);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  try {
    await service.start();
  } catch (error) {
    process.stderr.write(`${error.stack ?? error}\n`);
    await shutdown();
  }
}

if (process.argv[1]?.endsWith('/server.js') || process.argv[1]?.endsWith('\\server.js')) main();
