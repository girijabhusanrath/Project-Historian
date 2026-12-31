import { REPORT_TOPICS } from '../lib/topics.js';

const topicByType = {
  REPORT_REQUESTED: REPORT_TOPICS.reportRequested,
  REPORT_GENERATED: REPORT_TOPICS.reportGenerated,
  REPORT_FAILED: REPORT_TOPICS.reportFailed,
  MAIL_REQUESTED: REPORT_TOPICS.mailRequested,
  MAIL_SENT: REPORT_TOPICS.mailSent,
  MAIL_FAILED: REPORT_TOPICS.mailFailed,
  NODE_READING_PERSISTED: REPORT_TOPICS.nodeReadingPersisted
};

export class OutboxService {
  constructor({ pool, producer, config, logger }) {
    this.pool = pool;
    this.producer = producer;
    this.config = config;
    this.logger = logger;
    this.timer = null;
    this.busy = false;
  }

  async publishBatch() {
    const { rows } = await this.pool.query(
      `SELECT event_id, event_type, aggregate_id, payload
       FROM reporting.report_outbox
       WHERE status = 'PENDING' AND available_at <= NOW()
       ORDER BY created_at
       LIMIT $1`,
      [this.config.REPORT_OUTBOX_BATCH_SIZE]
    );
    for (const row of rows) {
      const topic = topicByType[row.event_type];
      if (!topic) throw new Error(`No Kafka topic configured for outbox event ${row.event_type}.`);
      await this.producer.send({
        topic,
        messages: [{ key: row.aggregate_id, value: JSON.stringify({ eventId: row.event_id, ...row.payload }) }]
      });
      await this.pool.query(
        `UPDATE reporting.report_outbox SET status = 'PUBLISHED', published_at = NOW(),
           publish_attempts = publish_attempts + 1
         WHERE event_id = $1 AND status = 'PENDING'`,
        [row.event_id]
      );
    }
    return rows.length;
  }

  async start() {
    this.timer = setInterval(async () => {
      if (this.busy) return;
      this.busy = true;
      try {
        const count = await this.publishBatch();
        if (count) this.logger.debug({ count }, 'Outbox events published');
      } catch (error) {
        this.logger.error({ err: error }, 'Outbox publication failed');
      } finally {
        this.busy = false;
      }
    }, this.config.REPORT_OUTBOX_POLL_MILLISECONDS);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
