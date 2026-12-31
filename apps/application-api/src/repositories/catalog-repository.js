export class CatalogRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async listPlants() {
    const { rows } = await this.pool.query(
      'SELECT id, plant_name FROM plant ORDER BY plant_name ASC'
    );
    return rows.map((row) => ({ id: Number(row.id), plantName: row.plant_name }));
  }

  async listDevices(plantName) {
    const { rows } = await this.pool.query(
      `SELECT pd.id, pd.device_name
       FROM plant_device pd
       JOIN plant p ON p.id = pd.plant_id
       WHERE p.plant_name = $1
       ORDER BY pd.device_name ASC`,
      [plantName]
    );
    return rows.map((row) => ({ id: Number(row.id), deviceName: row.device_name }));
  }

  async listParameters(plantName, deviceName = null) {
    const { rows } = await this.pool.query(
      `SELECT dn.id, pd.device_name, dn.param_name, dn.unit, dn.colour
       FROM device_node dn
       JOIN plant_device pd ON pd.id = dn.device_id
       JOIN plant p ON p.id = pd.plant_id
       WHERE p.plant_name = $1
         AND ($2::text IS NULL OR pd.device_name = $2)
       ORDER BY pd.device_name ASC, dn.param_name ASC`,
      [plantName, deviceName]
    );
    return rows.map((row) => ({
      id: Number(row.id),
      deviceName: row.device_name,
      paramName: row.param_name,
      unit: row.unit,
      colour: row.colour
    }));
  }

  async listParametersByIds(plantName, parameterIds) {
    if (!parameterIds.length) return [];
    const { rows } = await this.pool.query(
      `SELECT dn.id, pd.device_name, dn.param_name, dn.unit, dn.colour
       FROM device_node dn
       JOIN plant_device pd ON pd.id = dn.device_id
       JOIN plant p ON p.id = pd.plant_id
       WHERE p.plant_name = $1 AND dn.id = ANY($2::bigint[])
       ORDER BY pd.device_name ASC, dn.param_name ASC`,
      [plantName, parameterIds]
    );
    return rows.map((row) => ({
      id: Number(row.id),
      deviceName: row.device_name,
      paramName: row.param_name,
      unit: row.unit,
      colour: row.colour
    }));
  }
}
