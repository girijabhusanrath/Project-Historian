import { z } from 'zod';

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  POSTGRES_URL: z.string().url(),
  POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  POSTGRES_SSL: booleanFromString,
  MYSQL_URL: z.string().url(),
  MYSQL_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  MYSQL_USERS_TABLE: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .default('users'),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().min(1).default('central-historian'),
  JWT_AUDIENCE: z.string().min(1).default('central-historian-web'),
  JWT_TTL_MINUTES: z.coerce.number().int().min(5).max(480).default(15),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(168).default(8),
  COOKIE_SECURE: booleanFromString,
  CORS_ORIGIN: z.string().url(),
  EXPORT_MAX_ROWS: z.coerce.number().int().min(1_000).max(5_000_000).default(1_000_000),
  QUERY_MAX_ROWS: z.coerce.number().int().min(1_000).max(1_000_000).default(100_000)
});

export function loadConfig(environment = process.env) {
  const config = schema.parse(environment);
  return Object.freeze({
    ...config,
    postgresSsl: config.POSTGRES_SSL ? { rejectUnauthorized: true } : false,
    jwtSecret: new TextEncoder().encode(config.JWT_SECRET)
  });
}
