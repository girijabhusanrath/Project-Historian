import { z } from 'zod';

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const csv = z
  .string()
  .min(1)
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  POSTGRES_URL: z.string().url(),
  POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  POSTGRES_SSL: booleanFromString,
  REDIS_URL: z.string().url(),
  KAFKA_BROKERS: csv,
  KAFKA_CLIENT_ID: z.string().min(1).default('historian-telemetry-service'),
  KAFKA_GROUP_ID: z.string().min(1).default('historian-telemetry-writer-v1'),
  JWT_SECRET: z.string().min(32),
  MAX_INGEST_BODY_BYTES: z.coerce.number().int().min(1024).max(104857600).default(26214400),
  LIVE_STALE_AFTER_SECONDS: z.coerce.number().int().min(10).default(60)
});

export function loadConfig(environment = process.env) {
  const values = configSchema.parse(environment);

  return Object.freeze({
    ...values,
    postgresSsl: values.POSTGRES_SSL ? { rejectUnauthorized: true } : false,
    jwtSecret: new TextEncoder().encode(values.JWT_SECRET)
  });
}
