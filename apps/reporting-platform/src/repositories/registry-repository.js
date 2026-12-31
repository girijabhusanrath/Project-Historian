import { inTransaction } from '../lib/postgres.js';
import { periodForCycle } from '@historian/reporting/periods-v2';

async function reconcileScheduleState(client, config, previousConfig) {
  if (config.trigger.type !== 'TIME_INTERVAL') {
    await client.query(
      `UPDATE reporting.report_schedule_state
       SET schedule_status = 'PAUSED', updated_at = NOW()
       WHERE report_id = $1`,
      [config.report.id]
    );
    return;
  }
  const scheduleChanged =
    previousConfig?.trigger?.type !== 'TIME_INTERVAL' ||
    JSON.stringify(previousConfig.trigger) !== JSON.stringify(config.trigger);
  if (!scheduleChanged) {
    if (config.report.enabled) {
      await client.query(
        `UPDATE reporting.report_schedule_state SET schedule_status = 'ACTIVE', updated_at = NOW()
         WHERE report_id = $1 AND schedule_status = 'PAUSED'`,
        [config.report.id]
      );
    } else {
      await client.query(
        `UPDATE reporting.report_schedule_state SET schedule_status = 'PAUSED', updated_at = NOW()
         WHERE report_id = $1`,
        [config.report.id]
      );
    }
    return;
  }
  const first = periodForCycle(config, 0);
  await client.query(
    `INSERT INTO reporting.report_schedule_state
       (report_id, anchor_start, cycle_number, next_start_time, next_end_time_exclusive, schedule_status)
     VALUES ($1, $2, 0, $2, $3, $4)
     ON CONFLICT (report_id) DO UPDATE SET
       anchor_start = EXCLUDED.anchor_start,
       cycle_number = 0,
       next_start_time = EXCLUDED.next_start_time,
       next_end_time_exclusive = EXCLUDED.next_end_time_exclusive,
       schedule_status = EXCLUDED.schedule_status,
       updated_at = NOW()`,
    [
      config.report.id,
      first.start.toUTC().toISO(),
      first.endExclusive.toUTC().toISO(),
      config.report.enabled ? 'ACTIVE' : 'PAUSED'
    ]
  );
}

async function seedNodeChangeBaseline(client, config) {
  if (config.trigger.type !== 'NODE_CHANGE' || !config.report.enabled) return;
  const node = config.nodes.find((item) => item.id === config.trigger.nodeRef);
  if (!node) return;
  const column = { NUMBER: 'v_num', BOOLEAN: 'v_bool', STRING: 'v_string' }[node.dataType];
  const nullExpression =
    node.dataType === 'NUMBER' && node.valueHandling.null === 'AS_ZERO'
      ? 'COALESCE(v_num, 0::double precision)'
      : column;
  const filters = [];
  if (node.valueHandling.null === 'IGNORE') filters.push(`${column} IS NOT NULL`);
  if (node.dataType === 'NUMBER' && node.valueHandling.zero === 'IGNORE') filters.push(`${nullExpression} <> 0`);
  const { rows } = await client.query(
    `SELECT time,
            ${nullExpression} AS value
     FROM opc_node_data
     WHERE device_node_id = $1
       ${filters.length ? `AND ${filters.join('\n       AND ')}` : ''}
     ORDER BY time DESC
     LIMIT 1`,
    [node.deviceNodeId]
  );
  const baseline = rows[0];
  await client.query(
    `INSERT INTO reporting.report_trigger_checkpoint
       (report_id, trigger_node_id, baseline_timestamp, baseline_value,
        last_observed_timestamp, last_observed_value,
        last_processed_timestamp, last_processed_value, reconciliation_status)
     VALUES ($1, $2, $3, $4::jsonb, $3, $4::jsonb, $3, $4::jsonb, 'READY')
     ON CONFLICT (report_id, trigger_node_id) DO NOTHING`,
    [
      config.report.id,
      node.deviceNodeId,
      baseline?.time ?? null,
      baseline ? JSON.stringify(baseline.value) : null
    ]
  );
}

export class ReportRegistryRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async recordValidation({ reportId, sourcePath, fileHash, status, errors = [], warnings = [] }) {
    await this.pool.query(
      `INSERT INTO reporting.report_validation_log
         (report_id, discovered_file_path, file_hash, validation_status, errors, warnings)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
      [reportId ?? null, sourcePath, fileHash ?? null, status, JSON.stringify(errors), JSON.stringify(warnings)]
    );
    if (reportId) {
      await this.pool.query(
        `UPDATE reporting.report_definition
         SET last_validated_at = NOW(),
             validation_status = CASE
               WHEN active_config_version IS NULL THEN 'INVALID'
               ELSE validation_status
             END,
             updated_at = NOW()
         WHERE report_id = $1`,
        [reportId]
      );
    }
  }

  async activate({ config, sourcePath, configHash, templatePath, templateHash }) {
    return inTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO reporting.report_definition
           (report_id, report_name, config_file_path, generation_model, trigger_type,
            enabled, validation_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (report_id) DO UPDATE SET
           report_name = EXCLUDED.report_name,
           config_file_path = EXCLUDED.config_file_path,
           generation_model = EXCLUDED.generation_model,
           trigger_type = EXCLUDED.trigger_type,
           enabled = EXCLUDED.enabled,
           validation_status = EXCLUDED.validation_status,
           last_validated_at = NOW(),
           updated_at = NOW()`,
        [
          config.report.id,
          config.report.name,
          sourcePath,
          config.report.generationModel,
          config.trigger.type,
          config.report.enabled,
          config.report.enabled ? 'ACTIVE' : 'DISABLED'
        ]
      );

      const current = await client.query(
        `SELECT active_config_version, active_config_hash, active_template_hash
         FROM reporting.report_definition
         WHERE report_id = $1
         FOR UPDATE`,
        [config.report.id]
      );
      if (
        current.rows[0]?.active_config_hash === configHash &&
        current.rows[0]?.active_template_hash === (templateHash ?? null)
      ) {
        await client.query(
          `UPDATE reporting.report_definition
           SET enabled = $2,
               validation_status = $3,
               last_validated_at = NOW(),
               updated_at = NOW()
           WHERE report_id = $1`,
          [config.report.id, config.report.enabled, config.report.enabled ? 'ACTIVE' : 'DISABLED']
        );
        await reconcileScheduleState(client, config, config);
        await seedNodeChangeBaseline(client, config);
        return { version: current.rows[0].active_config_version, changed: false };
      }

      const priorConfigResult = current.rows[0]?.active_config_version
        ? await client.query(
            `SELECT config_json FROM reporting.report_config_version
             WHERE report_id = $1 AND config_version = $2`,
            [config.report.id, current.rows[0].active_config_version]
          )
        : { rows: [] };
      const previousConfig = priorConfigResult.rows[0]?.config_json ?? null;

      const priorVersion = await client.query(
        `SELECT config_version
         FROM reporting.report_config_version
         WHERE report_id = $1 AND config_hash = $2
           AND template_hash IS NOT DISTINCT FROM $3
         ORDER BY config_version DESC LIMIT 1`,
        [config.report.id, configHash, templateHash ?? null]
      );
      let version = priorVersion.rows[0]?.config_version;
      if (!version) {
        const maximum = await client.query(
          `SELECT COALESCE(MAX(config_version), 0) AS version
           FROM reporting.report_config_version
           WHERE report_id = $1`,
          [config.report.id]
        );
        version = Number(maximum.rows[0].version) + 1;
        await client.query(
          `INSERT INTO reporting.report_config_version
             (report_id, config_version, config_json, config_hash, template_path,
              template_hash, validation_status, validation_errors, activated_at)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, 'VALID', '[]'::jsonb, NOW())`,
          [config.report.id, version, JSON.stringify(config), configHash, templatePath ?? null, templateHash ?? null]
        );
      }

      await client.query(
        `UPDATE reporting.report_config_version
         SET activated_at = NOW()
         WHERE report_id = $1 AND config_version = $2`,
        [config.report.id, version]
      );
      await client.query(
        `UPDATE reporting.report_definition
         SET active_config_version = $2, active_config_hash = $3,
             active_template_hash = $4, enabled = $5, validation_status = $6,
             last_validated_at = NOW(), updated_at = NOW()
         WHERE report_id = $1`,
        [config.report.id, version, configHash, templateHash ?? null, config.report.enabled, config.report.enabled ? 'ACTIVE' : 'DISABLED']
      );
      await reconcileScheduleState(client, config, previousConfig);
      await seedNodeChangeBaseline(client, config);
      return { version, changed: true };
    });
  }

  async listActiveDefinitions() {
    const { rows } = await this.pool.query(
      `SELECT d.report_id, d.report_name, d.enabled, d.generation_model,
              d.trigger_type, d.active_config_version, d.active_config_hash,
              v.config_json
       FROM reporting.report_definition d
       JOIN reporting.report_config_version v
         ON v.report_id = d.report_id AND v.config_version = d.active_config_version
       WHERE d.enabled AND d.validation_status = 'ACTIVE'
       ORDER BY d.report_id`
    );
    return rows.map((row) => ({
      reportId: row.report_id,
      reportName: row.report_name,
      generationModel: row.generation_model,
      triggerType: row.trigger_type,
      configVersion: row.active_config_version,
      configHash: row.active_config_hash,
      config: row.config_json
    }));
  }

  async getDefinition(reportId) {
    const { rows } = await this.pool.query(
      `SELECT d.*, v.config_json
       FROM reporting.report_definition d
       LEFT JOIN reporting.report_config_version v
         ON v.report_id = d.report_id AND v.config_version = d.active_config_version
       WHERE d.report_id = $1`,
      [reportId]
    );
    return rows[0] ?? null;
  }

  async markRemovedExcept(sourcePaths) {
    await this.pool.query(
      `UPDATE reporting.report_definition
       SET enabled = FALSE,
           validation_status = 'DELETED',
           updated_at = NOW()
       WHERE config_file_path <> ALL($1::text[])
         AND validation_status <> 'DELETED'`,
      [sourcePaths]
    );
    await this.pool.query(
      `UPDATE reporting.report_schedule_state s
       SET schedule_status = 'PAUSED', updated_at = NOW()
       FROM reporting.report_definition d
       WHERE s.report_id = d.report_id AND d.validation_status = 'DELETED'`
    );
  }
}
