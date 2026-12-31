const CONFIG_QUERY = `
  SELECT
    p.id AS plant_id,
    p.plant_name,
    pd.id AS device_id,
    pd.device_name,
    dn.id AS device_node_id,
    dn.node_id,
    dn.param_name,
    dn.unit,
    dn.colour,
    COALESCE(na.alert_enabled, FALSE) AS alert_enabled,
    na.high_max,
    na.high_min,
    na.low_max,
    na.low_min,
    na.above_hmax_com,
    na.bw_hmax_min_com,
    na.bw_lmin_max_com,
    na.low_lmin_com
  FROM plant p
  JOIN plant_device pd ON pd.plant_id = p.id
  JOIN device_node dn ON dn.device_id = pd.id
  LEFT JOIN node_alert na ON na.device_node_id = dn.id
`;

const separator = '\u001f';

export function configKey(plantName, deviceName, nodeId) {
  return [plantName, deviceName, nodeId].join(separator);
}

export class ConfigurationRepository {
  constructor(pool, logger) {
    this.pool = pool;
    this.logger = logger;
    this.nodes = new Map();
    this.devices = new Map();
    this.lastLoadedAt = 0;
  }

  async refresh() {
    const { rows } = await this.pool.query(CONFIG_QUERY);
    const nodes = new Map();
    const devices = new Map();

    for (const row of rows) {
      const node = {
        plantId: Number(row.plant_id),
        plantName: row.plant_name,
        deviceId: Number(row.device_id),
        deviceName: row.device_name,
        deviceNodeId: Number(row.device_node_id),
        nodeId: row.node_id,
        paramName: row.param_name,
        unit: row.unit,
        colour: row.colour,
        alert: {
          enabled: row.alert_enabled,
          highMax: row.high_max,
          highMin: row.high_min,
          lowMax: row.low_max,
          lowMin: row.low_min,
          aboveHighMaxComment: row.above_hmax_com,
          betweenHighComment: row.bw_hmax_min_com,
          betweenLowComment: row.bw_lmin_max_com,
          lowMinComment: row.low_lmin_com
        }
      };

      nodes.set(configKey(node.plantName, node.deviceName, node.nodeId), node);
      const deviceKey = `${node.plantName}${separator}${node.deviceName}`;
      const device = devices.get(deviceKey) ?? {
        plantId: node.plantId,
        plantName: node.plantName,
        deviceId: node.deviceId,
        deviceName: node.deviceName,
        nodes: []
      };
      device.nodes.push(node);
      devices.set(deviceKey, device);
    }

    this.nodes = nodes;
    this.devices = devices;
    this.lastLoadedAt = Date.now();
    this.logger.info(
      { configuredNodes: nodes.size, configuredDevices: devices.size },
      'Configuration cache refreshed'
    );
  }

  async ensureFresh(maxAgeMs = 300_000) {
    if (Date.now() - this.lastLoadedAt > maxAgeMs) await this.refresh();
  }

  getNode(plantName, deviceName, nodeId) {
    return this.nodes.get(configKey(plantName, deviceName, nodeId));
  }

  getDevice(plantName, deviceName) {
    return this.devices.get(`${plantName}${separator}${deviceName}`);
  }

  getPlantDevices(plantName) {
    return [...this.devices.values()].filter((device) => device.plantName === plantName);
  }
}
