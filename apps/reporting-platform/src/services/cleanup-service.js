import { unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

export class ReportCleanupService {
  constructor({ pool, config, logger }) {
    this.pool = pool;
    this.config = config;
    this.logger = logger;
    this.timer = null;
  }

  async runOnce() {
    const { rows } = await this.pool.query(
      `SELECT run_id, file_path FROM reporting.report_execution
       WHERE file_path IS NOT NULL
         AND COALESCE((config_snapshot #>> '{output,retention,enabled}')::boolean, TRUE)
         AND completed_at < NOW() - (COALESCE(config_snapshot #>> '{output,retention,days}', $1::text) || ' days')::interval
       ORDER BY completed_at LIMIT 500`,
      [this.config.REPORT_RETENTION_DAYS]
    );
    let removed = 0;
    for (const row of rows) {
      const target = resolve(row.file_path);
      const root = resolve(this.config.REPORT_OUTPUT_DIRECTORY);
      if (target !== root && !target.startsWith(`${root}${sep}`)) {
        this.logger.error({ runId: row.run_id, target }, 'Retention cleanup refused a path outside REPORT_OUTPUT_DIRECTORY');
        continue;
      }
      try {
        await unlink(target);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.logger.error({ err: error, runId: row.run_id }, 'Generated report artifact could not be removed');
          continue;
        }
      }
      await this.pool.query(`UPDATE reporting.report_execution SET file_path = NULL WHERE run_id = $1`, [row.run_id]);
      removed += 1;
    }
    const outboxResult = await this.pool.query(
      `DELETE FROM reporting.report_outbox
       WHERE status = 'PUBLISHED' AND created_at < NOW() - ($1::text || ' days')::interval`,
      [this.config.REPORT_OUTBOX_RETENTION_DAYS]
    );
    if (outboxResult.rowCount) this.logger.info({ removedOutboxEvents: outboxResult.rowCount }, 'Published outbox events pruned');
    return removed;
  }

  async start() {
    const once = async () => {
      try {
        const removed = await this.runOnce();
        if (removed) this.logger.info({ removed }, 'Expired report artifacts removed');
      } catch (error) {
        this.logger.error({ err: error }, 'Report artifact retention pass failed');
      }
    };
    await once();
    this.timer = setInterval(once, 60 * 60 * 1000);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
