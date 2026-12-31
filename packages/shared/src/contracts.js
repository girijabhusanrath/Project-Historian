export const PAYLOAD_TYPES = Object.freeze({
  LIVE: 'opc_data',
  HISTORICAL: 'hist_opc_data'
});

export const ALERT_LEVELS = Object.freeze({
  HIGH_MAX: 'HIGH_MAX',
  HIGH: 'HIGH',
  LOW: 'LOW',
  LOW_MIN: 'LOW_MIN'
});

export const ALERT_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  RESOLVED: 'RESOLVED'
});

export const KAFKA_TOPICS = Object.freeze({
  TELEMETRY: 'historian.telemetry.v1',
  DEAD_LETTER: 'historian.telemetry.dlq.v1',
  REPORT_JOBS: 'historian.report.jobs.v1'
});

export const LIVE_EVENT_SCHEMA_VERSION = 1;

export function makeTelemetryKey({ payloadType, plantName, deviceName }) {
  return `${payloadType}:${plantName}:${deviceName}`;
}

export function makePlantTelemetryKey(plantName) {
  return `plant:${plantName}`;
}
