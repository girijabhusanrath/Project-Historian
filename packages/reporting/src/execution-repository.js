const RETRY_DELAYS_MINUTES = [3, 10, 20];

export class ScheduledReportExecutionRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async claimScheduledExecution({ report, period, configSnapshot }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO scheduled_report_execution (
           report_id, report_name, config_version, config_snapshot,
           period_start, period_end, scheduled_for, status, attempt_count, next_attempt_at
         ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, 'QUEUED', 0, NOW())
         ON CONFLICT (report_id, period_start, period_end) DO NOTHING
         RETURNING id`,
        [
          report.id,
          report.reportName,
          report.version,
          JSON.stringify(configSnapshot),
          period.start.toUTC().toISO(),
          period.end.toUTC().toISO(),
          period.triggerAt.toUTC().toISO()
        ]
      );
      if (!rows[0]) {
        await client.query('COMMIT');
        return null;
      }
      await client.query(
        `INSERT INTO scheduled_report_outbox (execution_id, attempt_number, available_at, status)
         VALUES ($1, 0, $2, 'PENDING')`,
        [rows[0].id, period.triggerAt.toUTC().toISO()]
      );
      await client.query('COMMIT');
      return Number(rows[0].id);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async latestScheduledPeriodStart(reportId) {
    const { rows } = await this.pool.query(
      `SELECT period_start
       FROM scheduled_report_execution
       WHERE report_id = $1
       ORDER BY period_start DESC
       LIMIT 1`,
      [reportId]
    );
    return rows[0]?.period_start ?? null;
  }

  async assertReportNodesBelongToPlant(report) {
    const requestedIds = [...new Set(report.parameters.map((parameter) => parameter.deviceNodeId))];
    const { rows } = await this.pool.query(
      `SELECT dn.id
       FROM device_node dn
       JOIN plant_device pd ON pd.id = dn.device_id
       JOIN plant p ON p.id = pd.plant_id
       WHERE p.plant_name = $1 AND dn.id = ANY($2::bigint[])`,
      [report.plantName, requestedIds]
    );
    const found = new Set(rows.map((row) => Number(row.id)));
    const missing = requestedIds.filter((id) => !found.has(id));
    if (missing.length) {
      throw new Error(
        `Report ${report.id} references node IDs not configured for plant ${report.plantName}: ${missing.join(', ')}`
      );
    }
  }

  async listPendingOutbox(limit = 100) {
    const { rows } = await this.pool.query(
      `SELECT o.id, o.execution_id, o.attempt_number
       FROM scheduled_report_outbox o
       JOIN scheduled_report_execution e ON e.id = o.execution_id
       WHERE o.status = 'PENDING'
         AND o.available_at <= NOW()
         AND e.status IN ('QUEUED', 'RETRY_PENDING')
       ORDER BY o.available_at, o.id
       LIMIT $1`,
      [limit]
    );
    return rows.map((row) => ({
      id: Number(row.id),
      executionId: Number(row.execution_id),
      attemptNumber: row.attempt_number
    }));
  }

  async markOutboxPublished(outboxId) {
    await this.pool.query(
      `UPDATE scheduled_report_outbox
       SET status = 'PUBLISHED', published_at = NOW()
       WHERE id = $1 AND status = 'PENDING'`,
      [outboxId]
    );
  }

  async claimExecutionForWork(executionId) {
    const { rows } = await this.pool.query(
      `UPDATE scheduled_report_execution
       SET status = 'RUNNING', started_at = NOW(), error_message = NULL
       WHERE id = $1
         AND status IN ('QUEUED', 'RETRY_PENDING')
         AND next_attempt_at <= NOW()
       RETURNING id, report_id, report_name, config_snapshot, period_start, period_end, attempt_count`,
      [executionId]
    );
    if (!rows[0]) return null;
    const row = rows[0];
    return {
      id: Number(row.id),
      reportId: row.report_id,
      reportName: row.report_name,
      configSnapshot: row.config_snapshot,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      attemptCount: row.attempt_count
    };
  }

  async cancelExecution(executionId, reason) {
    await this.pool.query(
      `UPDATE scheduled_report_execution
       SET status = 'CANCELLED', finished_at = NOW(), error_message = $2
       WHERE id = $1 AND status IN ('QUEUED', 'RETRY_PENDING', 'RUNNING')`,
      [executionId, reason.slice(0, 10_000)]
    );
  }

  async markEmailSending(executionId) {
    const { rowCount } = await this.pool.query(
      `UPDATE scheduled_report_execution SET status = 'EMAIL_SENDING' WHERE id = $1 AND status = 'RUNNING'`,
      [executionId]
    );
    if (rowCount !== 1)
      throw new Error(`Execution ${executionId} cannot transition to EMAIL_SENDING`);
  }

  async markSent({ executionId, filePath, fileName, fileSizeBytes, mailMessageId, recipients }) {
    const { rowCount } = await this.pool.query(
      `UPDATE scheduled_report_execution
       SET status = 'SENT', finished_at = NOW(), generated_file_path = $2,
           generated_file_name = $3, generated_file_size_bytes = $4,
           mail_message_id = $5, recipients = $6::jsonb
       WHERE id = $1 AND status = 'EMAIL_SENDING'`,
      [
        executionId,
        filePath,
        fileName,
        fileSizeBytes,
        mailMessageId ?? null,
        JSON.stringify(recipients)
      ]
    );
    if (rowCount !== 1) throw new Error(`Execution ${executionId} could not be marked SENT`);
  }

  async markFailedAttempt({ executionId, errorMessage }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        `SELECT attempt_count FROM scheduled_report_execution WHERE id = $1 FOR UPDATE`,
        [executionId]
      );
      if (!current.rows[0])
        throw new Error(`Scheduled report execution ${executionId} does not exist`);
      const failedAttempts = Number(current.rows[0].attempt_count) + 1;
      if (failedAttempts > RETRY_DELAYS_MINUTES.length) {
        await client.query(
          `UPDATE scheduled_report_execution
           SET status = 'FAILED', attempt_count = $2, finished_at = NOW(), error_message = $3
           WHERE id = $1`,
          [executionId, failedAttempts, errorMessage.slice(0, 10_000)]
        );
        await client.query('COMMIT');
        return { final: true, attemptCount: failedAttempts };
      }
      const delayMinutes = RETRY_DELAYS_MINUTES[failedAttempts - 1];
      const retry = await client.query(
        `UPDATE scheduled_report_execution
         SET status = 'RETRY_PENDING', attempt_count = $2,
             next_attempt_at = NOW() + ($3::text || ' minutes')::interval,
             error_message = $4
         WHERE id = $1
         RETURNING next_attempt_at`,
        [executionId, failedAttempts, delayMinutes, errorMessage.slice(0, 10_000)]
      );
      await client.query(
        `INSERT INTO scheduled_report_outbox (execution_id, attempt_number, available_at, status)
         VALUES ($1, $2, $3, 'PENDING')`,
        [executionId, failedAttempts, retry.rows[0].next_attempt_at]
      );
      await client.query('COMMIT');
      return { final: false, attemptCount: failedAttempts, delayMinutes };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
