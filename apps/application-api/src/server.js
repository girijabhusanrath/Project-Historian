import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { AppError } from '@historian/shared';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';
import { loadConfig } from './config.js';
import { createMySqlPool } from './lib/mysql.js';
import { createPostgresPool } from './lib/postgres.js';
import { createRedisClient } from './lib/redis.js';
import { AlertRepository } from './repositories/alert-repository.js';
import { CatalogRepository } from './repositories/catalog-repository.js';
import { CustomReportRepository } from './repositories/custom-report-repository.js';
import { HistorianQueryRepository } from './repositories/historian-query-repository.js';
import { UserRepository } from './repositories/user-repository.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerHistorianRoutes } from './routes/historian.js';
import { AuthService } from './services/auth-service.js';
import { SessionService } from './services/session-service.js';

function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'historian_api_' });
  return {
    registry,
    requestDuration: new Histogram({
      name: 'historian_api_http_request_duration_seconds',
      help: 'Application API HTTP request duration',
      labelNames: ['method', 'route', 'status_code'],
      registers: [registry]
    })
  };
}

export async function buildApplicationApi(environment = process.env) {
  const config = loadConfig(environment);
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password']
    },
    genReqId: () => randomUUID(),
    requestIdHeader: 'x-request-id'
  });
  const metrics = createMetrics();
  const postgres = createPostgresPool(config);
  const mysql = createMySqlPool(config);
  const redis = await createRedisClient(config, app.log);
  const sessionService = new SessionService({ redis, config });
  const authService = new AuthService({
    userRepository: new UserRepository(mysql, config.MYSQL_USERS_TABLE),
    sessionService
  });
  const catalogRepository = new CatalogRepository(postgres);
  const customReportRepository = new CustomReportRepository(postgres);
  const historianRepository = new HistorianQueryRepository(postgres);
  const alertRepository = new AlertRepository(postgres);

  await app.register(cookie);
  await app.register(cors, { origin: config.CORS_ORIGIN, credentials: true });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(rateLimit, {
    global: true,
    max: 1_000,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.ip
  });
  await app.register(swagger, {
    openapi: { info: { title: 'Central Historian Application API', version: '1.0.0' } }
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
    const known = error instanceof AppError;
    const statusCode = known
      ? error.statusCode
      : error.statusCode && error.statusCode < 500
        ? error.statusCode
        : 500;
    request.log[statusCode >= 500 ? 'error' : 'warn'](
      { err: error },
      'Application API request failed'
    );
    reply.code(statusCode).send({
      error: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : 'An unexpected server error occurred.',
      requestId: request.id,
      details: known ? error.details : undefined
    });
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_request, reply) => {
    try {
      await Promise.all([postgres.query('SELECT 1'), mysql.query('SELECT 1'), redis.ping()]);
      return { status: 'ready' };
    } catch (error) {
      return reply.code(503).send({ status: 'not-ready', reason: error.message });
    }
  });
  app.get('/metrics', async (_request, reply) => {
    reply.header('Content-Type', metrics.registry.contentType);
    return metrics.registry.metrics();
  });

  await registerAuthRoutes(app, { authService, sessionService, config });
  await registerCatalogRoutes(app, { catalogRepository, sessionService });
  await registerHistorianRoutes(app, {
    historianRepository,
    catalogRepository,
    customReportRepository,
    sessionService,
    config
  });
  await registerAlertRoutes(app, { alertRepository, sessionService, config });

  async function start() {
    await app.listen({ host: config.HOST, port: config.PORT });
  }

  async function stop() {
    await app.close();
    await Promise.allSettled([postgres.end(), mysql.end(), redis.quit()]);
  }

  return { app, start, stop, config };
}

async function main() {
  const service = await buildApplicationApi();
  const shutdown = async (signal) => {
    service.app.log.info({ signal }, 'Shutting down application API');
    await service.stop();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  try {
    await service.start();
  } catch (error) {
    service.app.log.fatal({ err: error }, 'Application API failed to start');
    await service.stop().catch(() => {});
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
