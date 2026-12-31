import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import nodemailer from 'nodemailer';
import { REPORT_TOPICS } from '../lib/topics.js';

export class MailWorkerService {
  constructor({ pool, consumer, config, logger }) {
    this.pool = pool;
    this.consumer = consumer;
    this.config = config;
    this.logger = logger;
    this.timer = null;
    this.transport = nodemailer.createTransport({
      host: config.REPORT_MAIL_HOST,
      port: config.REPORT_MAIL_PORT,
      secure: config.REPORT_MAIL_SECURE,
      auth: { user: config.REPORT_MAIL_USER, pass: config.REPORT_MAIL_APP_PASSWORD }
    });
  }

  async process(message) {
    const event = JSON.parse(message.value.toString());
    const delivery = await this.pool.query(
      `UPDATE reporting.report_delivery SET status = 'SENDING', attempt_count = attempt_count + 1,
         last_attempt_at = NOW(), updated_at = NOW()
       WHERE delivery_id = $1 AND status IN ('QUEUED', 'RETRY_PENDING') AND next_attempt_at <= NOW()
       RETURNING *`,
      [event.deliveryId]
    );
    if (!delivery.rowCount) return;
    const entry = delivery.rows[0];
    try {
      const runResult = await this.pool.query(
        `SELECT e.file_path, e.file_name, e.report_id, e.period_start, e.period_end_exclusive,
                e.error_message, e.trigger_detail, d.delivery_kind,
                e.config_snapshot->'email' AS email_config
         FROM reporting.report_execution e
         JOIN reporting.report_delivery d ON d.run_id = e.run_id AND d.delivery_id = $2
         WHERE e.run_id = $1`,
        [entry.run_id, entry.delivery_id]
      );
      const run = runResult.rows[0];
      if (!run) throw new Error('Delivery refers to a missing report execution.');
      if (run.delivery_kind === 'REPORT' && !run.file_path) throw new Error('Generated report artifact is missing from execution state.');
      const recipients = entry.recipients;
      const allowed = new Set(this.config.REPORT_ALLOWED_RECIPIENT_DOMAINS.map((domain) => domain.toLowerCase()));
      for (const recipient of [...(recipients.to ?? []), ...(recipients.cc ?? []), ...(recipients.bcc ?? [])]) {
        const domain = String(recipient).split('@').at(-1).toLowerCase();
        if (!allowed.has(domain)) throw new Error(`Recipient domain ${domain} is not allowlisted.`);
      }
      const emailConfig = run.email_config;
      const failureAlert = run.delivery_kind === 'FAILURE_ALERT';
      const mailMessage = {
        from: { name: this.config.REPORT_MAIL_FROM_NAME, address: this.config.REPORT_MAIL_USER },
        to: recipients.to ?? [],
        cc: recipients.cc ?? [],
        bcc: recipients.bcc ?? [],
        subject: failureAlert
          ? `Report generation failed: ${run.report_id}`
          : emailConfig.message.subject,
        text: failureAlert
          ? `Report ${run.report_id} failed to generate.\n\nPeriod: ${new Date(run.period_start).toISOString()} to ${new Date(run.period_end_exclusive).toISOString()} (end exclusive)\n\nError:\n${run.error_message ?? 'No error detail was recorded.'}`
          : emailConfig.message.body
      };
      if (!failureAlert && emailConfig.attachment.enabled) {
        const details = await stat(run.file_path);
        if (details.size > this.config.REPORT_MAX_ATTACHMENT_BYTES) {
          throw new Error(`Report attachment ${details.size} bytes exceeds configured limit ${this.config.REPORT_MAX_ATTACHMENT_BYTES}.`);
        }
        mailMessage.attachments = [{ filename: run.file_name, content: await readFile(run.file_path) }];
      }
      const result = await this.transport.sendMail(mailMessage);
      await this.pool.query(
        `UPDATE reporting.report_delivery SET status = 'SENT', sent_at = NOW(), message_id = $2,
           error_message = NULL, updated_at = NOW() WHERE delivery_id = $1 AND status = 'SENDING'`,
        [entry.delivery_id, result.messageId]
      );
      await this.pool.query(
        `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
         VALUES ($1, 'MAIL_SENT', $2, $3::jsonb)`,
        [randomUUID(), entry.delivery_id, JSON.stringify({ deliveryId: entry.delivery_id, runId: entry.run_id })]
      );
    } catch (error) {
      const attempt = Number(entry.attempt_count);
      const retryDelay = this.config.REPORT_RETRY_DELAYS_MINUTES[attempt - 1];
      const retryAt = attempt <= this.config.REPORT_MAX_RETRIES && retryDelay !== undefined
        ? new Date(Date.now() + retryDelay * 60_000)
        : null;
      await this.pool.query(
        `UPDATE reporting.report_delivery SET status = $2, next_attempt_at = COALESCE($3, next_attempt_at),
           error_message = $4, updated_at = NOW() WHERE delivery_id = $1 AND status = 'SENDING'`,
        [entry.delivery_id, retryAt ? 'RETRY_PENDING' : 'FAILED', retryAt, String(error?.stack ?? error).slice(0, 8000)]
      );
      if (retryAt) {
        await this.pool.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload, available_at)
           VALUES ($1, 'MAIL_REQUESTED', $2, $3::jsonb, $4)`,
          [randomUUID(), entry.delivery_id, JSON.stringify({ deliveryId: entry.delivery_id, runId: entry.run_id }), retryAt]
        );
      } else {
        await this.pool.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
           VALUES ($1, 'MAIL_FAILED', $2, $3::jsonb)`,
          [randomUUID(), entry.delivery_id, JSON.stringify({ deliveryId: entry.delivery_id, runId: entry.run_id, error: error.message })]
        );
      }
      throw error;
    }
  }

  async recoverUncertainSends() {
    const result = await this.pool.query(
      `UPDATE reporting.report_delivery SET status = 'FAILED',
         error_message = 'SMTP send may have completed before worker interruption; delivery was not retried automatically.',
         updated_at = NOW()
       WHERE status = 'SENDING' AND last_attempt_at < NOW() - INTERVAL '1 hour'
       RETURNING delivery_id, run_id`,
    );
    for (const delivery of result.rows) {
      await this.pool.query(
        `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
         VALUES ($1, 'MAIL_FAILED', $2, $3::jsonb)`,
        [randomUUID(), delivery.delivery_id, JSON.stringify({
          deliveryId: delivery.delivery_id,
          runId: delivery.run_id,
          error: 'SMTP outcome is uncertain; automatic resend was suppressed.'
        })]
      );
      this.logger.error({ ...delivery }, 'Mail delivery state is uncertain and requires review');
    }
  }

  async start() {
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: REPORT_TOPICS.mailRequested, fromBeginning: true });
    this.timer = setInterval(() => {
      this.recoverUncertainSends().catch((error) => this.logger.error({ err: error }, 'Mail uncertainty recovery failed'));
    }, 60_000);
    this.timer.unref();
    await this.consumer.run({ eachMessage: async ({ message }) => {
      try { await this.process(message); }
      catch (error) { this.logger.error({ err: error }, 'Mail request processing failed'); throw error; }
    } });
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.consumer.disconnect();
    this.transport.close();
  }
}
