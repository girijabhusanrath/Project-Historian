import { randomUUID } from 'node:crypto';
import { inTransaction } from '../lib/postgres.js';
import { latestDueCycle, periodForCycle } from '@historian/reporting/periods-v2';

export class ExecutionRepository {
  constructor(pool, failureNotifyTo = null) {
    this.pool = pool;
    this.failureNotifyTo = failureNotifyTo;
  }

  async scheduleDueReports(now, maxBacklog) {
    return inTransaction(this.pool, async (client) => {
      const dueStates = await client.query(
        `SELECT d.report_id, d.active_config_version, d.active_config_hash,
                v.template_hash, v.config_json, s.cycle_number
         FROM reporting.report_schedule_state s
         JOIN reporting.report_definition d ON d.report_id = s.report_id
         JOIN reporting.report_config_version v
           ON v.report_id = d.report_id AND v.config_version = d.active_config_version
         WHERE s.schedule_status = 'ACTIVE' AND d.enabled AND d.validation_status = 'ACTIVE'
         ORDER BY s.next_end_time_exclusive
         FOR UPDATE OF s SKIP LOCKED`
      );
      const created = [];
      const backlogWarnings = [];
      for (const row of dueStates.rows) {
        const latest = latestDueCycle(row.config_json, now);
        if (latest === null || latest < Number(row.cycle_number)) continue;
        const first = Number(row.cycle_number);
        const reportBacklogLimit = row.config_json.trigger.catchUp.maxBacklog;
        const batchLimit = Math.min(maxBacklog, reportBacklogLimit);
        const target = Math.min(latest, first + batchLimit - 1);
        if (latest > target) backlogWarnings.push({ reportId: row.report_id, dueCount: latest - first + 1, batchCount: target - first + 1 });
        for (let cycle = first; cycle <= target; cycle += 1) {
          const period = periodForCycle(row.config_json, cycle);
          const runId = randomUUID();
          const idempotencyKey = `${row.report_id}:v${row.active_config_version}:cycle:${cycle}`;
          const triggerDetail = {
            cycleNumber: cycle,
            displayEnd: period.displayEnd.toUTC().toISO(),
            endExclusive: period.endExclusive.toUTC().toISO()
          };
          const inserted = await client.query(
            `INSERT INTO reporting.report_execution
               (run_id, idempotency_key, report_id, config_version, config_hash, template_hash,
                trigger_type, trigger_detail, config_snapshot, period_start, period_end_exclusive, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'TIME_INTERVAL', $7::jsonb, $8::jsonb, $9, $10, 'QUEUED')
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING run_id`,
            [runId, idempotencyKey, row.report_id, row.active_config_version, row.active_config_hash,
              row.template_hash, JSON.stringify(triggerDetail), JSON.stringify(row.config_json),
              period.start.toUTC().toISO(), period.endExclusive.toUTC().toISO()]
          );
          if (!inserted.rowCount) continue;
          const eventId = randomUUID();
          await client.query(
            `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
             VALUES ($1, 'REPORT_REQUESTED', $2, $3::jsonb)`,
            [eventId, runId, JSON.stringify({ runId, reportId: row.report_id })]
          );
          created.push({ runId, reportId: row.report_id, cycle });
        }
        const next = periodForCycle(row.config_json, target + 1);
        const complete = !next;
        await client.query(
          `UPDATE reporting.report_schedule_state
           SET cycle_number = $2,
               next_start_time = $3,
               next_end_time_exclusive = $4,
               schedule_status = $5,
               updated_at = NOW()
           WHERE report_id = $1`,
          [row.report_id, complete ? target : target + 1,
            complete ? periodForCycle(row.config_json, target).start.toUTC().toISO() : next.start.toUTC().toISO(),
            complete ? periodForCycle(row.config_json, target).endExclusive.toUTC().toISO() : next.endExclusive.toUTC().toISO(),
            complete ? 'COMPLETE' : 'ACTIVE']
        );
      }
      return { created, backlogWarnings };
    });
  }

  async claimRun(runId) {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE reporting.report_execution
         SET status = 'RUNNING', started_at = COALESCE(started_at, NOW()),
             lease_expires_at = NOW() + INTERVAL '5 minutes', attempt_count = attempt_count + 1
         WHERE run_id = $1
           AND (status IN ('QUEUED', 'RETRY_PENDING') OR (status = 'RUNNING' AND lease_expires_at < NOW()))
           AND next_attempt_at <= NOW()
         RETURNING *`,
        [runId]
      );
      if (!result.rowCount) return null;
      return result.rows[0];
    });
  }

  async heartbeatRun(runId) {
    await this.pool.query(
      `UPDATE reporting.report_execution SET lease_expires_at = NOW() + INTERVAL '5 minutes'
       WHERE run_id = $1 AND status = 'RUNNING'`,
      [runId]
    );
  }

  async completeRun(runId, artifact) {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE reporting.report_execution
         SET status = 'GENERATED', file_path = $2, file_name = $3, file_size_bytes = $4,
             error_message = NULL, completed_at = NOW(), lease_expires_at = NULL
         WHERE run_id = $1 AND status = 'RUNNING'
         RETURNING report_id, config_version, config_snapshot, trigger_detail, trigger_type`,
        [runId, artifact.path, artifact.name, artifact.size]
      );
      if (!result.rowCount) return null;
      const execution = result.rows[0];
      const config = execution.config_snapshot;
      const recipients = config.email.recipients;
      const hasRecipients = recipients && (recipients.to?.length || recipients.cc?.length || recipients.bcc?.length);
      if (config.email.enabled && hasRecipients) {
        const deliveryId = randomUUID();
        await client.query(
          `INSERT INTO reporting.report_delivery (delivery_id, run_id, recipients, status)
           VALUES ($1, $2, $3::jsonb, 'QUEUED')`,
          [deliveryId, runId, JSON.stringify(recipients)]
        );
        await client.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
           VALUES ($1, 'MAIL_REQUESTED', $2, $3::jsonb)`,
          [randomUUID(), deliveryId, JSON.stringify({ deliveryId, runId })]
        );
      }
      await client.query(
        `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
         VALUES ($1, 'REPORT_GENERATED', $2, $3::jsonb)`,
        [randomUUID(), runId, JSON.stringify({ runId, fileName: artifact.name })]
      );
      return execution;
    });
  }

  async failRun(runId, error, retryAt) {
    await inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE reporting.report_execution
         SET status = $2, error_message = $3, next_attempt_at = COALESCE($4, next_attempt_at),
             completed_at = CASE WHEN $2 = 'FAILED' THEN NOW() ELSE NULL END,
             lease_expires_at = NULL
         WHERE run_id = $1 AND status = 'RUNNING'
         RETURNING report_id, config_snapshot`,
        [runId, retryAt ? 'RETRY_PENDING' : 'FAILED', String(error?.stack ?? error).slice(0, 8000), retryAt ?? null]
      );
      if (result.rowCount && retryAt) {
        await client.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload, available_at)
           VALUES ($1, 'REPORT_REQUESTED', $2, $3::jsonb, $4)`,
          [randomUUID(), runId, JSON.stringify({ runId, reportId: result.rows[0].report_id }), retryAt]
        );
      } else if (result.rowCount) {
        await client.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
           VALUES ($1, 'REPORT_FAILED', $2, $3::jsonb)`,
          [randomUUID(), runId, JSON.stringify({ runId, reportId: result.rows[0].report_id, error: String(error?.message ?? error) })]
        );
        const notifyTo = this.failureNotifyTo;
        if (notifyTo) {
          const deliveryId = randomUUID();
          await client.query(
            `INSERT INTO reporting.report_delivery
               (delivery_id, run_id, delivery_kind, recipients, status)
             VALUES ($1, $2, 'FAILURE_ALERT', $3::jsonb, 'QUEUED')`,
            [deliveryId, runId, JSON.stringify({ to: [notifyTo], cc: [], bcc: [] })]
          );
          await client.query(
            `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
             VALUES ($1, 'MAIL_REQUESTED', $2, $3::jsonb)`,
            [randomUUID(), deliveryId, JSON.stringify({ deliveryId, runId, failureAlert: true })]
          );
        }
      }
    });
  }
}
