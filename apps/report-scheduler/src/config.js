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

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  POSTGRES_URL: z.string().url(),
  POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  POSTGRES_SSL: booleanFromString,
  KAFKA_BROKERS: csv,
  KAFKA_CLIENT_ID: z.string().min(1).default('historian-report-scheduler-v1'),
  REPORT_CONFIG_DIRECTORY: z.string().min(1),
  REPORT_SCHEDULER_POLL_SECONDS: z.coerce.number().int().min(5).max(300).default(30),
  REPORT_SCHEDULER_MAX_BACKFILL_PERIODS: z.coerce.number().int().min(1).max(500).default(50)
});

export function loadConfig(environment = process.env) {
  const values = schema.parse(environment);
  return Object.freeze({
    ...values,
    postgresSsl: values.POSTGRES_SSL ? { rejectUnauthorized: true } : false
  });
}
