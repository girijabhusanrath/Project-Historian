import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DateTime } from 'luxon';
import nodemailer from 'nodemailer';
import pino from 'pino';
import { z } from 'zod';
import { KAFKA_TOPICS } from '@historian/shared/contracts';
import { loadScheduledReports, scheduledReportSchema } from '@historian/reporting/config';
import { ScheduledReportExecutionRepository } from '@historian/reporting/execution-repository';
import { queryReportData } from '@historian/reporting/query';
import { buildReportWorkbook } from '@historian/reporting/excel';
import { renderTemplate, templateValues } from '@historian/reporting/templates';
import { loadConfig } from './config.js';
import { createConsumer, createPostgresPool } from './lib.js';

const jobSchema = z.object({
  schemaVersion: z.literal(1),
  executionId: z.number().int().positive(),
  attemptNumber: z.number().int().min(0)
});

function allowedAddress(address, domains) {
  const at = address.lastIndexOf('@');
  return at > 0 && domains.includes(address.slice(at + 1).toLowerCase());
}

function assertRecipients(report, config) {
  for (const address of [...report.email.to, ...report.email.cc]) {
    if (!allowedAddress(address, config.REPORT_ALLOWED_RECIPIENT_DOMAINS)) {
      throw new Error(`Recipient ${address} is not in REPORT_ALLOWED_RECIPIENT_DOMAINS`);
    }
  }
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createOrReuseWorkbook({ report, period, reportData, config, executionId }) {
  const values = templateValues({ report, period, fileName: '' });
  const fileName = renderTemplate(report.workbook.fileNameTemplate, values);
  const directory = resolve(config.REPORT_OUTPUT_DIRECTORY, report.id);
  const filePath = join(directory, fileName);
  if (!filePath.startsWith(`${directory}${process.platform === 'win32' ? '\\' : '/'}`))
    throw new Error('Unsafe generated report path');
  await mkdir(directory, { recursive: true });
  if (await fileExists(filePath)) {
    const existing = await stat(filePath);
    if (existing.size > config.REPORT_MAX_ATTACHMENT_BYTES)
      throw new Error(`ATTACHMENT_TOO_LARGE: ${existing.size} bytes`);
    return { fileName, filePath, fileSizeBytes: existing.size };
  }
  const temporaryPath = join(directory, `.tmp-${executionId}-${randomUUID()}.xlsx`);
  try {
    const workbook = buildReportWorkbook({ report, period, reportData, fileName });
    await workbook.xlsx.writeFile(temporaryPath);
    const fileStats = await stat(temporaryPath);
    if (fileStats.size > config.REPORT_MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `ATTACHMENT_TOO_LARGE: ${fileStats.size} bytes exceeds ${config.REPORT_MAX_ATTACHMENT_BYTES}`
      );
    }
    await rename(temporaryPath, filePath);
    return { fileName, filePath, fileSizeBytes: fileStats.size };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

function makeTransport(config) {
  return nodemailer.createTransport({
    host: config.REPORT_MAIL_HOST,
    port: config.REPORT_MAIL_PORT,
    secure: false,
    requireTLS: true,
    auth: { user: config.REPORT_MAIL_USER, pass: config.REPORT_MAIL_APP_PASSWORD },
    tls: { minVersion: 'TLSv1.2' }
  });
}

export async function buildReportWorker(environment = process.env) {
  const config = loadConfig(environment);
  const logger = pino({ level: config.LOG_LEVEL, redact: ['REPORT_MAIL_APP_PASSWORD'] });
  const pool = createPostgresPool(config);
  const repository = new ScheduledReportExecutionRepository(pool);
  const consumer = createConsumer(config, logger);
  const transporter = makeTransport(config);

  async function sendFailureNotification(execution, error) {
    if (!allowedAddress(config.REPORT_FAILURE_NOTIFY_TO, config.REPORT_ALLOWED_RECIPIENT_DOMAINS))
      return;
    await transporter.sendMail({
      from: { name: config.REPORT_MAIL_FROM_NAME, address: config.REPORT_MAIL_USER },
      to: config.REPORT_FAILURE_NOTIFY_TO,
      subject: `FAILED: Scheduled report ${execution.reportName}`,
      text: `Report execution ${execution.id} failed after all retries.\nPeriod: ${execution.periodStart} to ${execution.periodEnd}\nError: ${error.message}`
    });
  }

  async function processJob(job) {
    const execution = await repository.claimExecutionForWork(job.executionId);
    if (!execution) return;
    let emailAccepted = false;
    try {
      const report = scheduledReportSchema.parse(execution.configSnapshot);
      const activeDefinitions = await loadScheduledReports(config.REPORT_CONFIG_DIRECTORY);
      const activeDefinition = activeDefinitions.find((definition) => definition.id === report.id);
      if (!activeDefinition?.enabled) {
        await repository.cancelExecution(
          execution.id,
          'Report is disabled or no longer exists in active JSON configuration.'
        );
        logger.info(
          { executionId: execution.id, reportId: report.id },
          'Scheduled report cancelled because configuration is disabled'
        );
        return;
      }
      assertRecipients(report, config);
      const period = {
        start: DateTime.fromISO(execution.periodStart, { setZone: true }).setZone(report.timezone),
        end: DateTime.fromISO(execution.periodEnd, { setZone: true }).setZone(report.timezone)
      };
      const data = await queryReportData(pool, report, period, { maxRows: config.REPORT_MAX_ROWS });
      const generated = await createOrReuseWorkbook({
        report,
        period,
        reportData: data,
        config,
        executionId: execution.id
      });
      const values = templateValues({ report, period, fileName: generated.fileName });
      await repository.markEmailSending(execution.id);
      const message = await transporter.sendMail({
        from: { name: config.REPORT_MAIL_FROM_NAME, address: config.REPORT_MAIL_USER },
        to: report.email.to,
        cc: report.email.cc.length ? report.email.cc : undefined,
        subject: renderTemplate(report.email.subjectTemplate, values),
        text: renderTemplate(report.email.bodyTemplate, values),
        attachments: [
          {
            filename: generated.fileName,
            path: generated.filePath,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          }
        ]
      });
      emailAccepted = true;
      await repository.markSent({
        executionId: execution.id,
        ...generated,
        mailMessageId: message.messageId,
        recipients: { to: report.email.to, cc: report.email.cc }
      });
      logger.info(
        { executionId: execution.id, fileName: generated.fileName, messageId: message.messageId },
        'Scheduled report sent'
      );
    } catch (error) {
      if (emailAccepted) {
        logger.fatal(
          { err: error, executionId: execution.id },
          'Office 365 accepted email but audit update failed; not retrying to avoid duplicate delivery'
        );
        return;
      }
      const outcome = await repository.markFailedAttempt({
        executionId: execution.id,
        errorMessage: error.message
      });
      logger.error(
        { err: error, executionId: execution.id, ...outcome },
        'Scheduled report execution failed'
      );
      if (outcome.final)
        await sendFailureNotification(execution, error).catch((mailError) =>
          logger.error(
            { err: mailError, executionId: execution.id },
            'Failure notification could not be sent'
          )
        );
    }
  }

  return {
    async start() {
      await pool.query('SELECT 1');
      await transporter.verify();
      await consumer.connect();
      await consumer.subscribe({ topic: KAFKA_TOPICS.REPORT_JOBS, fromBeginning: false });
      await consumer.run({
        partitionsConsumedConcurrently: 1,
        eachMessage: async ({ message }) => {
          if (!message.value) throw new Error('Scheduled report Kafka message is empty');
          await processJob(jobSchema.parse(JSON.parse(message.value.toString('utf8'))));
        }
      });
      logger.info('Report worker started');
    },
    async stop() {
      await consumer.disconnect();
      await pool.end();
    }
  };
}

async function main() {
  const service = await buildReportWorker();
  const shutdown = async () => {
    await service.stop().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await service.start();
  } catch (error) {
    process.stderr.write(`${error.stack ?? error}\n`);
    await service.stop().catch(() => {});
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith('/server.js') || process.argv[1]?.endsWith('\\server.js')) main();
