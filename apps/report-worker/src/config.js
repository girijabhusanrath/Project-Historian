import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');
const csv = z
  .string()
  .min(1)
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  POSTGRES_URL: z.string().url(),
  POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  POSTGRES_SSL: bool,
  KAFKA_BROKERS: csv,
  KAFKA_CLIENT_ID: z.string().min(1).default('historian-report-worker-v1'),
  KAFKA_GROUP_ID: z.string().min(1).default('historian-report-worker-v1'),
  REPORT_CONFIG_DIRECTORY: z.string().min(1),
  REPORT_OUTPUT_DIRECTORY: z.string().min(1),
  REPORT_MAX_ATTACHMENT_BYTES: z.coerce.number().int().min(1_024).default(7_340_032),
  REPORT_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000).default(100_000),
  REPORT_ALLOWED_RECIPIENT_DOMAINS: csv,
  REPORT_FAILURE_NOTIFY_TO: z.string().email(),
  REPORT_MAIL_HOST: z.string().min(1).default('smtp.office365.com'),
  REPORT_MAIL_PORT: z.coerce.number().int().default(587),
  REPORT_MAIL_USER: z.string().email(),
  REPORT_MAIL_APP_PASSWORD: z.string().min(1),
  REPORT_MAIL_FROM_NAME: z.string().min(1).max(100).default('Central Historian')
});

export function loadConfig(environment = process.env) {
  const values = schema.parse(environment);
  return Object.freeze({
    ...values,
    postgresSsl: values.POSTGRES_SSL ? { rejectUnauthorized: true } : false
  });
}
