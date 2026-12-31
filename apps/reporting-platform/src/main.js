import pino from 'pino';
import Fastify from 'fastify';
import { loadPlatformConfig } from './config.js';
import { createKafka, createConsumer, createProducer } from './lib/kafka.js';
import { createPostgresPool } from './lib/postgres.js';
import { ConfigurationRegistryService } from './services/registry-service.js';
import { ReportSchedulerService } from './services/scheduler-service.js';
import { OutboxService } from './services/outbox-service.js';
import { ReportWorkerService } from './services/report-worker-service.js';
import { MailWorkerService } from './services/mail-worker-service.js';
import { NodeMonitorService } from './services/node-monitor-service.js';
import { ReportCleanupService } from './services/cleanup-service.js';

const role = process.argv[2];
const supported = new Set(['registry', 'scheduler', 'node-monitor', 'outbox', 'worker', 'mail', 'cleanup', 'api']);
if (!supported.has(role)) throw new Error(`Usage: node src/main.js ${[...supported].join('|')}`);

const config = loadPlatformConfig(process.env, role);
const logger = pino({ level: config.LOG_LEVEL, base: { service: `report-${role}` } });
const pool = createPostgresPool(config, `historian-report-${role}`);
const kafka = createKafka(config, logger);
const producer = createProducer(kafka);
let service;

try {
  if (role === 'registry') {
    service = new ConfigurationRegistryService({ pool, config, logger });
    await service.start();
  } else if (role === 'scheduler') {
    service = new ReportSchedulerService({ pool, config, logger });
    await service.start();
  } else if (role === 'outbox') {
    await producer.connect();
    service = new OutboxService({ pool, producer, config, logger });
    await service.start();
  } else if (role === 'worker') {
    const consumer = createConsumer(kafka, `${config.KAFKA_GROUP_PREFIX}-worker`);
    service = new ReportWorkerService({ pool, consumer, config, logger });
    await service.start();
  } else if (role === 'mail') {
    const consumer = createConsumer(kafka, `${config.KAFKA_GROUP_PREFIX}-mail`);
    service = new MailWorkerService({ pool, consumer, config, logger });
    await service.start();
  } else if (role === 'node-monitor') {
    const consumer = createConsumer(kafka, `${config.KAFKA_GROUP_PREFIX}-node-monitor`);
    service = new NodeMonitorService({ pool, consumer, logger });
    await service.start();
  } else if (role === 'cleanup') {
    service = new ReportCleanupService({ pool, config, logger });
    await service.start();
  } else if (role === 'api') {
    const app = Fastify({ loggerInstance: logger });
    app.get('/health', async () => ({ status: 'ok', service: 'reporting-platform' }));
    app.addHook('preHandler', async (request, reply) => {
      if (request.url === '/health') return;
      const authorization = request.headers.authorization ?? '';
      if (authorization !== `Bearer ${config.REPORT_PLATFORM_API_TOKEN}`) {
        return reply.code(401).send({ error: 'Unauthorized' });
      }
    });
    app.get('/reports', async () => {
      const { rows } = await pool.query(
        `SELECT report_id, report_name, enabled, generation_model, trigger_type, validation_status,
                active_config_version, last_validated_at, updated_at
         FROM reporting.report_definition ORDER BY report_id`
      );
      return rows;
    });
    app.get('/reports/:reportId/executions', async (request) => {
      const { rows } = await pool.query(
        `SELECT run_id, period_start, period_end_exclusive, status, file_name, error_message,
                requested_at, completed_at
         FROM reporting.report_execution WHERE report_id = $1
         ORDER BY requested_at DESC LIMIT 100`,
        [request.params.reportId]
      );
      return rows;
    });
    await app.listen({ host: config.HOST, port: config.PORT });
    service = { stop: () => app.close() };
  } else {
    throw new Error(`Role ${role} has not been implemented yet.`);
  }
} catch (error) {
  logger.fatal({ err: error }, 'Reporting platform startup failed');
  await pool.end();
  process.exitCode = 1;
  throw error;
}

async function shutdown(signal) {
  logger.info({ signal }, 'Stopping reporting platform service');
  try { await service?.stop?.(); } catch (error) { logger.error({ err: error }, 'Service shutdown failed'); }
  try { await producer.disconnect(); } catch {}
  await pool.end();
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
