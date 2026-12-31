function mapAlert(row) {
  return {
    time: row.time,
    plantName: row.plant_name,
    deviceName: row.device_name,
    parameterId: Number(row.parameter_id),
    paramName: row.param_name,
    unit: row.unit,
    colour: row.colour,
    alertLevel: row.alert_level,
    triggerValue: row.trigger_value,
    message: row.message,
    status: row.status
  };
}

const BASE_ALERTS = `
  FROM node_alert_log log
  JOIN device_node dn ON dn.id = log.device_node_id
  JOIN plant_device pd ON pd.id = dn.device_id
  JOIN plant p ON p.id = pd.plant_id
`;

export class AlertRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async listActive(plantNames) {
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ON (log.device_node_id)
        log.time, log.alert_level, log.trigger_value, log.message, log.status,
        p.plant_name, pd.device_name, dn.id AS parameter_id, dn.param_name, dn.unit, dn.colour
       ${BASE_ALERTS}
       WHERE p.plant_name = ANY($1::text[]) AND log.status = 'ACTIVE'
       ORDER BY log.device_node_id, log.time DESC, log.alert_level DESC`,
      [plantNames]
    );
    return rows.map(mapAlert);
  }

  async listRecords({
    plantNames,
    plantName,
    deviceName,
    parameterIds = [],
    status,
    alertLevel,
    startTime,
    endTime,
    limit
  }) {
    const { rows } = await this.pool.query(
      `SELECT
        log.time, log.alert_level, log.trigger_value, log.message, log.status,
        p.plant_name, pd.device_name, dn.id AS parameter_id, dn.param_name, dn.unit, dn.colour
       ${BASE_ALERTS}
       WHERE p.plant_name = ANY($1::text[])
         AND ($2::text IS NULL OR p.plant_name = $2)
         AND ($3::text IS NULL OR pd.device_name = $3)
         AND (cardinality($4::bigint[]) = 0 OR dn.id = ANY($4::bigint[]))
         AND ($5::text IS NULL OR log.status = $5)
         AND ($6::text IS NULL OR log.alert_level = $6)
         AND ($7::timestamptz IS NULL OR log.time >= $7)
         AND ($8::timestamptz IS NULL OR log.time <= $8)
       ORDER BY log.time DESC, dn.id DESC, log.alert_level DESC
       LIMIT $9`,
      [
        plantNames,
        plantName,
        deviceName,
        parameterIds,
        status,
        alertLevel,
        startTime,
        endTime,
        limit
      ]
    );
    return rows.map(mapAlert);
  }
}
