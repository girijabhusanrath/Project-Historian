import { withTransaction } from '../lib/postgres.js';

const INSERT_READINGS = `
  INSERT INTO opc_node_data (time, device_node_id, v_num, v_bool, v_string)
  SELECT *
  FROM UNNEST(
    $1::timestamptz[],
    $2::bigint[],
    $3::double precision[],
    $4::boolean[],
    $5::text[]
  ) AS incoming(time, device_node_id, v_num, v_bool, v_string)
  ON CONFLICT (device_node_id, time) DO NOTHING
  RETURNING time, device_node_id, v_num, v_bool, v_string
`;

const INSERT_ALERTS = `
  INSERT INTO node_alert_log (time, device_node_id, alert_level, trigger_value, message, status)
  SELECT *
  FROM UNNEST(
    $1::timestamptz[],
    $2::bigint[],
    $3::text[],
    $4::double precision[],
    $5::text[],
    $6::text[]
  ) AS incoming(time, device_node_id, alert_level, trigger_value, message, status)
  ON CONFLICT (device_node_id, time, alert_level) DO NOTHING
`;

const RESOLVE_ALERTS = `
  UPDATE node_alert_log AS alert_log
  SET status = 'RESOLVED'
  FROM UNNEST($1::bigint[], $2::timestamptz[]) AS normal_reading(device_node_id, observed_at)
  WHERE alert_log.device_node_id = normal_reading.device_node_id
    AND alert_log.status = 'ACTIVE'
    AND alert_log.time <= normal_reading.observed_at
`;

export class HistorianRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async persist(readings, buildAlertChanges) {
    if (readings.length === 0) return [];

    return withTransaction(this.pool, async (client) => {
      const inserted = await client.query(INSERT_READINGS, [
        readings.map((reading) => reading.observedAt),
        readings.map((reading) => reading.deviceNodeId),
        readings.map((reading) => reading.vNum),
        readings.map((reading) => reading.vBool),
        readings.map((reading) => reading.vString)
      ]);

      const insertedKeys = new Set(
        inserted.rows.map((row) => `${Number(row.device_node_id)}:${new Date(row.time).getTime()}`)
      );
      const acceptedKeys = new Set();
      const insertedReadings = readings.filter((reading) => {
        const key = `${reading.deviceNodeId}:${reading.observedAt.getTime()}`;
        if (!insertedKeys.has(key) || acceptedKeys.has(key)) return false;
        acceptedKeys.add(key);
        return true;
      });
      const rejectedReadings = readings.filter((reading) =>
        !acceptedKeys.has(`${reading.deviceNodeId}:${reading.observedAt.getTime()}`)
      );
      if (rejectedReadings.length) {
        const conflicts = await client.query(
          `SELECT incoming.time, incoming.device_node_id,
                  jsonb_build_object('vNum', stored.v_num, 'vBool', stored.v_bool, 'vString', stored.v_string) AS persisted_value,
                  jsonb_build_object('vNum', incoming.v_num, 'vBool', incoming.v_bool, 'vString', incoming.v_string) AS rejected_value
           FROM UNNEST($1::timestamptz[], $2::bigint[], $3::double precision[], $4::boolean[], $5::text[])
             AS incoming(time, device_node_id, v_num, v_bool, v_string)
           JOIN opc_node_data stored
             ON stored.device_node_id = incoming.device_node_id AND stored.time = incoming.time
           WHERE ROW(stored.v_num, stored.v_bool, stored.v_string)
             IS DISTINCT FROM ROW(incoming.v_num, incoming.v_bool, incoming.v_string)`,
          [
            rejectedReadings.map((reading) => reading.observedAt),
            rejectedReadings.map((reading) => reading.deviceNodeId),
            rejectedReadings.map((reading) => reading.vNum),
            rejectedReadings.map((reading) => reading.vBool),
            rejectedReadings.map((reading) => reading.vString)
          ]
        );
        if (conflicts.rowCount) {
          await client.query(
            `INSERT INTO reporting.telemetry_duplicate_conflict
               (device_node_id, observed_at, persisted_value, rejected_value, occurrences)
             SELECT incoming.device_node_id, incoming.time, incoming.persisted_value, incoming.rejected_value,
                    COUNT(*)::bigint
             FROM UNNEST($1::bigint[], $2::timestamptz[], $3::jsonb[], $4::jsonb[])
               AS incoming(device_node_id, time, persisted_value, rejected_value)
             GROUP BY incoming.device_node_id, incoming.time, incoming.persisted_value, incoming.rejected_value
             ON CONFLICT (device_node_id, observed_at, rejected_value) DO UPDATE
             SET last_seen_at = NOW(), occurrences = reporting.telemetry_duplicate_conflict.occurrences + EXCLUDED.occurrences`,
            [conflicts.rows.map((row) => row.device_node_id), conflicts.rows.map((row) => row.time),
              conflicts.rows.map((row) => JSON.stringify(row.persisted_value)),
              conflicts.rows.map((row) => JSON.stringify(row.rejected_value))]
          );
        }
      }
      if (insertedReadings.length) {
        await client.query(
          `INSERT INTO reporting.report_outbox (event_id, event_type, aggregate_id, payload)
           SELECT gen_random_uuid(), 'NODE_READING_PERSISTED', incoming.device_node_id::text,
                  jsonb_build_object('deviceNodeId', incoming.device_node_id,
                    'time', incoming.time, 'vNum', incoming.v_num,
                    'vBool', incoming.v_bool, 'vString', incoming.v_string)
           FROM UNNEST($1::timestamptz[], $2::bigint[], $3::double precision[], $4::boolean[], $5::text[])
             AS incoming(time, device_node_id, v_num, v_bool, v_string)
           WHERE EXISTS (
             SELECT 1
             FROM reporting.report_definition d
             JOIN reporting.report_config_version v
               ON v.report_id = d.report_id AND v.config_version = d.active_config_version
             WHERE d.enabled AND d.validation_status = 'ACTIVE'
               AND d.trigger_type = 'NODE_CHANGE'
               AND EXISTS (
                 SELECT 1
                 FROM jsonb_array_elements(v.config_json->'nodes') AS configured_node
                 WHERE configured_node->>'id' = v.config_json->'trigger'->>'nodeRef'
                   AND configured_node->>'deviceNodeId' = incoming.device_node_id::text
               )
           )`,
          [
            insertedReadings.map((reading) => reading.observedAt),
            insertedReadings.map((reading) => reading.deviceNodeId),
            insertedReadings.map((reading) => reading.vNum),
            insertedReadings.map((reading) => reading.vBool),
            insertedReadings.map((reading) => reading.vString)
          ]
        );
      }
      const { alerts, normalLiveReadings } = buildAlertChanges(insertedReadings);

      if (alerts.length) {
        await client.query(INSERT_ALERTS, [
          alerts.map((alert) => alert.observedAt),
          alerts.map((alert) => alert.deviceNodeId),
          alerts.map((alert) => alert.alertLevel),
          alerts.map((alert) => alert.triggerValue),
          alerts.map((alert) => alert.message),
          alerts.map((alert) => alert.status)
        ]);
      }

      if (normalLiveReadings.length) {
        await client.query(RESOLVE_ALERTS, [
          normalLiveReadings.map((reading) => reading.deviceNodeId),
          normalLiveReadings.map((reading) => reading.observedAt)
        ]);
      }

      return insertedReadings;
    });
  }
}
