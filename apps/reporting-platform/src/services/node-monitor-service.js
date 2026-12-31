import { randomUUID } from 'node:crypto';
import { inTransaction } from '../lib/postgres.js';
import { nodeChangePeriod } from '@historian/reporting/periods-v2';
import { REPORT_TOPICS } from '../lib/topics.js';

const valueColumns = Object.freeze({ NUMBER: 'v_num', BOOLEAN: 'v_bool', STRING: 'v_string' });

function policyValue(node, row) {
  let value = row[valueColumns[node.dataType]];
  if (value === null || value === undefined) {
    if (node.dataType === 'NUMBER' && node.valueHandling.null === 'AS_ZERO') value = 0;
    else return { ignored: true };
  }
  if (node.dataType === 'NUMBER' && value === 0 && node.valueHandling.zero === 'IGNORE') return { ignored: true };
  return { ignored: false, value };
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function isChange(node, previous, current, deadband) {
  if (node.dataType === 'NUMBER' && deadband > 0) return Math.abs(Number(current) - Number(previous)) > deadband;
  return !same(previous, current);
}

export class NodeMonitorService {
  constructor({ pool, consumer, logger }) {
    this.pool = pool;
    this.consumer = consumer;
    this.logger = logger;
    this.timer = null;
  }

  async createExecution(client, { definition, node, previousAt, previousValue, currentAt, currentValue, eventId, revision, correctionOf = null, correctionReason = null }) {
    const period = nodeChangePeriod(previousAt, currentAt, definition.config.trigger.timezone);
    const runId = randomUUID();
    const key = `${definition.report_id}:v${definition.active_config_version}:node:${node.deviceNodeId}:${new Date(currentAt).toISOString()}:r${revision}${correctionOf ? `:correction:${runId}` : ''}`;
    const detail = {
      triggerNodeId: node.deviceNodeId,
      previousValue,
      currentValue,
      changedAt: new Date(currentAt).toISOString(),
      displayEnd: period.displayEnd.toUTC().toISO(),
      endExclusive: period.endExclusive.toUTC().toISO(),
      timelineRevision: revision,
      correction: Boolean(correctionOf),
      correctionReason
    };
    const inserted = await client.query(
      `INSERT INTO reporting.report_execution
         (run_id, idempotency_key, report_id, config_version, config_hash, template_hash,
          trigger_type, trigger_detail, trigger_event_id, corrects_run_id, timeline_revision,
          config_snapshot, period_start, period_end_exclusive, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12::jsonb, $13, $14, 'QUEUED')
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING run_id`,
      [runId, key, definition.report_id, definition.active_config_version, definition.active_config_hash,
        definition.active_template_hash, correctionOf ? 'CORRECTION' : 'NODE_CHANGE', JSON.stringify(detail),
        eventId, correctionOf, revision, JSON.stringify(definition.config), period.start.toUTC().toISO(),
        period.endExclusive.toUTC().toISO()]
    );
    if (inserted.rowCount) {
      await client.query(
        `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
         VALUES ($1, 'REPORT_REQUESTED', $2, $3::jsonb)`,
        [randomUUID(), runId, JSON.stringify({ runId, reportId: definition.report_id })]
      );
    }
    return inserted.rowCount ? runId : null;
  }

  async processReading(reading) {
    return inTransaction(this.pool, async (client) => {
      const reports = await client.query(
        `SELECT d.report_id, d.active_config_version, d.active_config_hash, d.active_template_hash,
                v.config_json
         FROM reporting.report_definition d
         JOIN reporting.report_config_version v
           ON v.report_id = d.report_id AND v.config_version = d.active_config_version
         WHERE d.enabled AND d.validation_status = 'ACTIVE' AND d.trigger_type = 'NODE_CHANGE'
           AND v.config_json @> jsonb_build_object('nodes', jsonb_build_array(
             jsonb_build_object('deviceNodeId', $1::bigint)))`,
        [reading.deviceNodeId]
      );
      const created = [];
      for (const row of reports.rows) {
        const config = row.config_json;
        const node = config.nodes.find((item) => item.deviceNodeId === Number(reading.deviceNodeId));
        if (!node || node.id !== config.trigger.nodeRef) continue;
        const normalized = policyValue(node, reading);
        if (normalized.ignored) continue;
        const checkpointResult = await client.query(
          `SELECT * FROM reporting.report_trigger_checkpoint
           WHERE report_id = $1 AND trigger_node_id = $2 FOR UPDATE`,
          [row.report_id, reading.deviceNodeId]
        );
        let checkpoint = checkpointResult.rows[0];
        if (!checkpoint) {
          await client.query(
            `INSERT INTO reporting.report_trigger_checkpoint
               (report_id, trigger_node_id, baseline_timestamp, baseline_value,
                last_observed_timestamp, last_observed_value, last_processed_timestamp,
                last_processed_value, reconciliation_status)
             VALUES ($1, $2, $3, $4::jsonb, $3, $4::jsonb, $3, $4::jsonb, 'READY')
             ON CONFLICT DO NOTHING`,
            [row.report_id, reading.deviceNodeId, reading.time, JSON.stringify(normalized.value)]
          );
          continue;
        }
        if (checkpoint.reconciliation_status !== 'READY') continue;
        if (checkpoint.last_observed_timestamp && new Date(reading.time) <= new Date(checkpoint.last_observed_timestamp)) {
          if (new Date(reading.time) < new Date(checkpoint.last_observed_timestamp)) {
            await client.query(
              `UPDATE reporting.report_trigger_checkpoint SET reconciliation_status = 'DIRTY',
                 dirty_from = LEAST(COALESCE(dirty_from, $3), $3), updated_at = NOW()
               WHERE report_id = $1 AND trigger_node_id = $2`,
              [row.report_id, reading.deviceNodeId, reading.time]
            );
            this.logger.warn({ reportId: row.report_id, deviceNodeId: reading.deviceNodeId, observedAt: reading.time }, 'Late node reading queued for chronological reconciliation');
          }
          continue;
        }
        const previousAt = checkpoint.last_observed_timestamp;
        const previousValue = checkpoint.last_observed_value;
        await client.query(
          `UPDATE reporting.report_trigger_checkpoint
           SET last_observed_timestamp = $3, last_observed_value = $4::jsonb,
               updated_at = NOW()
           WHERE report_id = $1 AND trigger_node_id = $2`,
          [row.report_id, reading.deviceNodeId, reading.time, JSON.stringify(normalized.value)]
        );
        if (previousAt && isChange(node, previousValue, normalized.value, config.trigger.changeDetection.numericDeadband)) {
          const eventId = randomUUID();
          const eventKey = `${row.report_id}:${reading.deviceNodeId}:${new Date(reading.time).toISOString()}`;
          const inserted = await client.query(
            `INSERT INTO reporting.report_trigger_event
               (trigger_event_id, report_id, trigger_node_id, observed_at, previous_observed_at,
                previous_value, current_value, event_key, timeline_revision, status)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 0, 'ACTIVE')
             ON CONFLICT (event_key) DO NOTHING RETURNING trigger_event_id`,
            [eventId, row.report_id, reading.deviceNodeId, reading.time, previousAt,
              JSON.stringify(previousValue), JSON.stringify(normalized.value), eventKey]
          );
          if (inserted.rowCount) {
            const definition = { ...row, config };
            const runId = await this.createExecution(client, {
              definition, node, previousAt, previousValue, currentAt: reading.time,
              currentValue: normalized.value, eventId, revision: 0
            });
            if (runId) created.push(runId);
            await client.query(
              `UPDATE reporting.report_trigger_checkpoint
               SET last_processed_timestamp = $3, last_processed_value = $4::jsonb, updated_at = NOW()
               WHERE report_id = $1 AND trigger_node_id = $2`,
              [row.report_id, reading.deviceNodeId, reading.time, JSON.stringify(normalized.value)]
            );
          }
        }
      }
      return created;
    });
  }

  async reconcileDirty() {
    const { rows } = await this.pool.query(
      `SELECT c.report_id, c.trigger_node_id
       FROM reporting.report_trigger_checkpoint c
       JOIN reporting.report_definition d ON d.report_id = c.report_id AND d.enabled
       WHERE c.reconciliation_status IN ('DIRTY', 'FAILED')
       ORDER BY c.updated_at LIMIT 20`
    );
    for (const target of rows) {
      try {
        await this.reconcileOne(target.report_id, target.trigger_node_id);
      } catch (error) {
        await this.pool.query(
          `UPDATE reporting.report_trigger_checkpoint SET reconciliation_status = 'FAILED',
             last_error = $3, updated_at = NOW()
           WHERE report_id = $1 AND trigger_node_id = $2`,
          [target.report_id, target.trigger_node_id, String(error?.stack ?? error).slice(0, 8000)]
        );
        this.logger.error({ err: error, ...target }, 'Node trigger timeline reconciliation failed; delivery remains paused');
      }
    }
  }

  async reconcileOne(reportId, deviceNodeId) {
    await inTransaction(this.pool, async (client) => {
      const { rows } = await client.query(
        `SELECT c.*, d.active_config_version, d.active_config_hash, d.active_template_hash,
                v.config_json
         FROM reporting.report_trigger_checkpoint c
         JOIN reporting.report_definition d ON d.report_id = c.report_id
         JOIN reporting.report_config_version v
           ON v.report_id = d.report_id AND v.config_version = d.active_config_version
         WHERE c.report_id = $1 AND c.trigger_node_id = $2 AND c.reconciliation_status IN ('DIRTY', 'FAILED')
         FOR UPDATE OF c`,
        [reportId, deviceNodeId]
      );
      const checkpoint = rows[0];
      if (!checkpoint) return;
      await client.query(
        `UPDATE reporting.report_trigger_checkpoint SET reconciliation_status = 'RECONCILING' WHERE report_id = $1 AND trigger_node_id = $2`,
        [reportId, deviceNodeId]
      );
      const config = checkpoint.config_json;
      const node = config.nodes.find((item) => item.deviceNodeId === Number(deviceNodeId));
      if (!node) throw new Error('Active node-change configuration no longer contains its trigger node.');
      const column = valueColumns[node.dataType];
      const data = await client.query(
        `SELECT time, ${column} AS value FROM opc_node_data
         WHERE device_node_id = $1 AND time > COALESCE($2, '-infinity'::timestamptz)
           AND time <= (SELECT MAX(last_observed_timestamp) FROM reporting.report_trigger_checkpoint
                        WHERE report_id = $3 AND trigger_node_id = $1)
         ORDER BY time ASC`,
        [deviceNodeId, checkpoint.baseline_timestamp, reportId]
      );
      const oldEvents = await client.query(
        `SELECT e.*, x.run_id, x.status AS run_status,
                EXISTS(SELECT 1 FROM reporting.report_delivery m WHERE m.run_id = x.run_id AND m.status = 'SENT') AS was_sent,
                EXISTS(SELECT 1 FROM reporting.report_delivery m WHERE m.run_id = x.run_id AND m.status = 'SENDING') AS sending
         FROM reporting.report_trigger_event e
         LEFT JOIN reporting.report_execution x ON x.trigger_event_id = e.trigger_event_id
         WHERE e.report_id = $1 AND e.trigger_node_id = $2
         ORDER BY e.observed_at`,
        [reportId, deviceNodeId]
      );
      const oldByTime = new Map(oldEvents.rows.map((event) => [new Date(event.observed_at).toISOString(), event]));
      let previousAt = checkpoint.baseline_timestamp;
      let previousValue = checkpoint.baseline_value;
      let revision = Number(checkpoint.timeline_revision) + 1;
      const retained = new Set();
      const definition = { ...checkpoint, config };
      for (const reading of data.rows) {
        const normalized = policyValue(node, { [column]: reading.value });
        if (normalized.ignored) continue;
        if (previousAt && isChange(node, previousValue, normalized.value, config.trigger.changeDetection.numericDeadband)) {
          const observedAt = new Date(reading.time).toISOString();
          const old = oldByTime.get(observedAt);
          const unchanged = old && new Date(old.previous_observed_at).toISOString() === new Date(previousAt).toISOString()
            && same(old.previous_value, previousValue) && same(old.current_value, normalized.value);
          if (unchanged) {
            retained.add(old.trigger_event_id);
            await client.query(
              `UPDATE reporting.report_trigger_event SET status = 'ACTIVE', timeline_revision = $2, updated_at = NOW()
               WHERE trigger_event_id = $1`,
              [old.trigger_event_id, revision]
            );
          } else {
            let correctionOf = null;
            if (old?.run_id) {
              if (old.was_sent || old.sending) correctionOf = old.run_id;
              else {
                await client.query(`UPDATE reporting.report_execution SET status = 'SUPERSEDED', completed_at = NOW() WHERE run_id = $1 AND status IN ('QUEUED','RUNNING','RETRY_PENDING','GENERATED')`, [old.run_id]);
                await client.query(`UPDATE reporting.report_delivery SET status = 'SUPERSEDED', updated_at = NOW() WHERE run_id = $1 AND status IN ('QUEUED','RETRY_PENDING','FAILED')`, [old.run_id]);
              }
            }
            const eventId = old?.trigger_event_id ?? randomUUID();
            const eventKey = `${reportId}:${deviceNodeId}:${observedAt}`;
            await client.query(
              `INSERT INTO reporting.report_trigger_event
                 (trigger_event_id, report_id, trigger_node_id, observed_at, previous_observed_at,
                  previous_value, current_value, event_key, timeline_revision, status)
               VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, 'ACTIVE')
               ON CONFLICT (event_key) DO UPDATE SET previous_observed_at = EXCLUDED.previous_observed_at,
                 previous_value = EXCLUDED.previous_value, current_value = EXCLUDED.current_value,
                 timeline_revision = EXCLUDED.timeline_revision, status = 'ACTIVE', updated_at = NOW()`,
              [eventId, reportId, deviceNodeId, reading.time, previousAt, JSON.stringify(previousValue), JSON.stringify(normalized.value), eventKey, revision]
            );
            await this.createExecution(client, {
              definition, node, previousAt, previousValue, currentAt: reading.time,
              currentValue: normalized.value, eventId, revision, correctionOf,
              correctionReason: correctionOf ? 'LATE_READING_CHANGED_NODE_TRANSITION' : null
            });
            retained.add(eventId);
          }
          revision += 1;
        }
        previousAt = reading.time;
        previousValue = normalized.value;
      }
      for (const event of oldEvents.rows) {
        if (retained.has(event.trigger_event_id)) continue;
        await client.query(`UPDATE reporting.report_trigger_event SET status = 'SUPERSEDED', timeline_revision = $2, updated_at = NOW() WHERE trigger_event_id = $1`, [event.trigger_event_id, revision]);
        if (event.run_id && !event.was_sent && !event.sending) {
          await client.query(`UPDATE reporting.report_execution SET status = 'SUPERSEDED', completed_at = NOW() WHERE run_id = $1 AND status IN ('QUEUED','RUNNING','RETRY_PENDING','GENERATED')`, [event.run_id]);
          await client.query(`UPDATE reporting.report_delivery SET status = 'SUPERSEDED', updated_at = NOW() WHERE run_id = $1 AND status IN ('QUEUED','RETRY_PENDING','FAILED')`, [event.run_id]);
        } else if (event.run_id && (event.was_sent || event.sending)) {
          await this.createExecution(client, {
            definition,
            node,
            previousAt: event.previous_observed_at,
            previousValue: event.previous_value,
            currentAt: event.observed_at,
            currentValue: event.current_value,
            eventId: event.trigger_event_id,
            revision,
            correctionOf: event.run_id,
            correctionReason: 'LATE_READING_REMOVED_NODE_TRANSITION'
          });
        }
      }
      await client.query(
        `UPDATE reporting.report_trigger_checkpoint
         SET last_observed_timestamp = $3, last_observed_value = $4::jsonb,
             last_processed_timestamp = $3, last_processed_value = $4::jsonb,
             timeline_revision = $5, dirty_from = NULL, reconciliation_status = 'READY',
             last_error = NULL, updated_at = NOW()
         WHERE report_id = $1 AND trigger_node_id = $2`,
        [reportId, deviceNodeId, previousAt, JSON.stringify(previousValue), revision]
      );
    });
  }

  async start() {
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: REPORT_TOPICS.nodeReadingPersisted, fromBeginning: true });
    this.timer = setInterval(() => {
      this.reconcileDirty().catch((error) => this.logger.error({ err: error }, 'Periodic node trigger reconciliation failed'));
    }, 30_000);
    this.timer.unref();
    await this.consumer.run({ eachMessage: async ({ message }) => {
      const reading = JSON.parse(message.value.toString());
      try {
        const created = await this.processReading(reading);
        if (created.length) this.logger.info({ created }, 'Node change report runs enqueued');
        await this.reconcileDirty();
      } catch (error) {
        this.logger.error({ err: error, deviceNodeId: reading.deviceNodeId, observedAt: reading.time }, 'Persisted node reading could not be processed');
        throw error;
      }
    } });
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.consumer.disconnect();
  }
}
