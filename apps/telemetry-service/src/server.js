import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { AppError } from '@historian/shared';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import { loadConfig } from './config.js';
import { startTelemetryConsumer } from './kafka/consumer.js';
import { createKafkaClients, connectKafka, disconnectKafka } from './lib/kafka.js';
import { createPostgresPool } from './lib/postgres.js';
import { closeRedisClients, createRedisClients } from './lib/redis.js';
import { ConfigurationRepository } from './repositories/config-repository.js';
import { HistorianRepository } from './repositories/historian-repository.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerLiveRoutes } from './routes/live.js';
import { LiveHub } from './services/live-hub.js';
import { LiveStateService } from './services/live-service.js';
import { SessionService } from './services/session-service.js';
import { TelemetryProcessor } from './services/telemetry-processor.js';

function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'historian_telemetry_' });
  return {
    registry,
    ingestEvents: new Counter({
      name: 'historian_telemetry_ingest_device_events_total',
      help: 'Accepted complete plant payloads published to Kafka',
      registers: [registry]
    }),
    readingsPersisted: new Counter({
      name: 'historian_telemetry_readings_persisted_total',
      help: 'New scalar readings persisted to TimescaleDB',
      registers: [registry]
    }),
    deadLettered: new Counter({
      name: 'historian_telemetry_dead_letter_total',
      help: 'Records sent to the Kafka dead-letter topic',
      registers: [registry]
    }),
    requestDuration: new Histogram({
      name: 'historian_telemetry_http_request_duration_seconds',
      help: 'Telemetry HTTP request duration',
      labelNames: ['method', 'route', 'status_code'],
      registers: [registry]
    })
  };
}

export async function buildTelemetryService(environment = process.env) {
  const config = loadConfig(environment);
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie']
    },
    bodyLimit: config.MAX_INGEST_BODY_BYTES,
    genReqId: () => randomUUID(),
    requestIdHeader: 'x-request-id'
  });
  const metrics = createMetrics();
  const postgres = createPostgresPool(config);
  const redis = await createRedisClients(config, app.log);
  const kafka = createKafkaClients(config, app.log);
  const configurationRepository = new ConfigurationRepository(postgres, app.log);
  const historianRepository = new HistorianRepository(postgres);
  const liveStateService = new LiveStateService({
    ...redis,
    logger: app.log,
    staleAfterSeconds: config.LIVE_STALE_AFTER_SECONDS
  });
  const sessionService = new SessionService({
    command: redis.command,
    jwtSecret: config.jwtSecret
  });
  const processor = new TelemetryProcessor({
    configurationRepository,
    historianRepository,
    liveStateService,
    logger: app.log,
    metrics
  });
  const liveHub = new LiveHub(redis.subscriber, app.log);
  const runtime = { kafkaConnected: false, consumerStarted: false };

  await app.register(cookie);
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(rateLimit, { global: false, hook: 'onRequest' });
  await app.register(websocket);
  await app.register(swagger, {
    openapi: { info: { title: 'Central Historian Telemetry API', version: '1.0.0' } }
  });
  await app.register(swaggerUi, { routePrefix: '/documentation' });

  app.addHook('onResponse', async (request, reply) => {
    metrics.requestDuration.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
        status_code: String(reply.statusCode)
      },
      reply.elapsedTime / 1000
    );
  });

  app.setErrorHandler((error, request, reply) => {
    const knownError = error instanceof AppError;
    const statusCode = knownError
      ? error.statusCode
      : error.statusCode && error.statusCode < 500
        ? error.statusCode
        : 500;
    request.log[statusCode >= 500 ? 'error' : 'warn']({ err: error }, 'Telemetry request failed');
    reply.code(statusCode).send({
      error: knownError ? error.code : 'INTERNAL_ERROR',
      message: knownError ? error.message : 'An unexpected server error occurred.',
      requestId: request.id,
      details: knownError ? error.details : undefined
    });
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_request, reply) => {
    try {
      await Promise.all([postgres.query('SELECT 1'), redis.command.ping()]);
      if (!runtime.kafkaConnected || !runtime.consumerStarted)
        throw new Error('Kafka runtime is not ready');
      return { status: 'ready', configurationLastLoadedAt: configurationRepository.lastLoadedAt };
    } catch (error) {
      return reply.code(503).send({ status: 'not-ready', reason: error.message });
    }
  });
  app.get('/metrics', async (_request, reply) => {
    reply.header('Content-Type', metrics.registry.contentType);
    return metrics.registry.metrics();
  });

  await registerIngestRoutes(app, { kafka, metrics });
  await registerLiveRoutes(app, {
    configurationRepository,
    liveStateService,
    sessionService,
    liveHub
  });

  async function start() {
    await configurationRepository.refresh();
    await connectKafka(kafka);
    runtime.kafkaConnected = true;
    await startTelemetryConsumer({ kafka, processor, logger: app.log, metrics });
    runtime.consumerStarted = true;
    await app.listen({ host: config.HOST, port: config.PORT });
  }

  async function stop() {
    runtime.consumerStarted = false;
    await app.close();
    await disconnectKafka(kafka);
    await closeRedisClients(redis);
    await postgres.end();
  }

  return { app, start, stop, config };
}

async function main() {
  const service = await buildTelemetryService();
  const shutdown = async (signal) => {
    service.app.log.info({ signal }, 'Shutting down telemetry service');
    await service.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await service.start();
  } catch (error) {
    service.app.log.fatal({ err: error }, 'Telemetry service failed to start');
    await service.stop().catch(() => {});
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
