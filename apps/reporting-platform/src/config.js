import { resolve } from 'node:path';
import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean));
const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3010),
  REPORT_PLATFORM_API_TOKEN: z.string().min(24).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  POSTGRES_URL: z.string().url(),
  POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  POSTGRES_SSL: booleanFromString,
  KAFKA_BROKERS: z.string().min(1).transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean)),
  KAFKA_CLIENT_ID: z.string().min(1).default('historian-report-platform-v1'),
  KAFKA_GROUP_PREFIX: z.string().min(1).default('historian-report-platform'),
  REPORT_CONFIG_DIRECTORY: z.string().min(1).default('config/automated-reports'),
  REPORT_TEMPLATE_DIRECTORY: z.string().min(1).default('config/report-templates'),
  REPORT_OUTPUT_DIRECTORY: z.string().min(1).default('generated-reports'),
  REPORT_CONFIG_RECONCILIATION_SECONDS: z.coerce.number().int().min(30).max(86400).default(1200),
  REPORT_SCHEDULER_POLL_SECONDS: z.coerce.number().int().min(1).max(300).default(10),
  REPORT_OUTBOX_POLL_MILLISECONDS: z.coerce.number().int().min(100).max(60000).default(1000),
  REPORT_OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  REPORT_MAX_BACKLOG: z.coerce.number().int().min(1).max(100000).default(1000),
  REPORT_MAX_ROWS: z.coerce.number().int().min(1).max(1000000).default(100000),
  REPORT_MAX_ATTACHMENT_BYTES: z.coerce.number().int().min(1024).default(7340032),
  REPORT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
  REPORT_OUTBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  REPORT_MAX_RETRIES: z.coerce.number().int().min(0).max(20).default(3),
  REPORT_RETRY_DELAYS_MINUTES: z.string().default('3,10,20'),
  REPORT_ALLOWED_RECIPIENT_DOMAINS: csv,
  REPORT_FAILURE_NOTIFY_TO: z.string().email().optional(),
  REPORT_MAIL_HOST: z.string().min(1).default('smtp.office365.com'),
  REPORT_MAIL_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  REPORT_MAIL_USER: z.string().email().optional(),
  REPORT_MAIL_APP_PASSWORD: z.string().optional(),
  REPORT_MAIL_FROM_NAME: z.string().min(1).max(100).default('Central Historian'),
  REPORT_MAIL_SECURE: booleanFromString
});

export function loadPlatformConfig(environment = process.env, role = 'worker') {
  const values = schema.parse(environment);
  const delays = values.REPORT_RETRY_DELAYS_MINUTES.split(',').map((item) => Number(item.trim()));
  if (delays.some((delay) => !Number.isInteger(delay) || delay < 0)) {
    throw new Error('REPORT_RETRY_DELAYS_MINUTES must be comma-separated nonnegative integers.');
  }
  if (values.REPORT_MAX_RETRIES > delays.length) {
    throw new Error('REPORT_RETRY_DELAYS_MINUTES must include at least REPORT_MAX_RETRIES delays.');
  }
  if (role === 'mail') {
    if (!values.REPORT_MAIL_USER || !values.REPORT_MAIL_APP_PASSWORD) {
      throw new Error('REPORT_MAIL_USER and REPORT_MAIL_APP_PASSWORD are required by the mail worker.');
    }
    if (!values.REPORT_ALLOWED_RECIPIENT_DOMAINS.length) {
      throw new Error('REPORT_ALLOWED_RECIPIENT_DOMAINS is required by the mail worker.');
    }
    const failureDomain = values.REPORT_FAILURE_NOTIFY_TO?.split('@').at(-1).toLowerCase();
    if (failureDomain && !values.REPORT_ALLOWED_RECIPIENT_DOMAINS.map((domain) => domain.toLowerCase()).includes(failureDomain)) {
      throw new Error('REPORT_FAILURE_NOTIFY_TO must use a domain listed in REPORT_ALLOWED_RECIPIENT_DOMAINS.');
    }
  }
  if (role === 'api' && !values.REPORT_PLATFORM_API_TOKEN) {
    throw new Error('REPORT_PLATFORM_API_TOKEN is required by the reporting API.');
  }
  return Object.freeze({
    ...values,
    REPORT_RETRY_DELAYS_MINUTES: delays,
    REPORT_CONFIG_DIRECTORY: resolve(values.REPORT_CONFIG_DIRECTORY),
    REPORT_TEMPLATE_DIRECTORY: resolve(values.REPORT_TEMPLATE_DIRECTORY),
    REPORT_OUTPUT_DIRECTORY: resolve(values.REPORT_OUTPUT_DIRECTORY),
    postgresSsl: values.POSTGRES_SSL ? { rejectUnauthorized: true } : false
  });
}
