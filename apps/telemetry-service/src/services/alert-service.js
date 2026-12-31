import { ALERT_LEVELS, ALERT_STATUS, PAYLOAD_TYPES } from '@historian/shared';

export function evaluateAlert(reading) {
  if (!reading.alert.enabled || typeof reading.value !== 'number') return null;

  const { alert } = reading;
  if (
    alert.highMax !== null &&
    alert.highMax !== undefined &&
    reading.value >= Number(alert.highMax)
  ) {
    return { level: ALERT_LEVELS.HIGH_MAX, message: alert.aboveHighMaxComment };
  }
  if (
    alert.highMin !== null &&
    alert.highMin !== undefined &&
    reading.value >= Number(alert.highMin)
  ) {
    return { level: ALERT_LEVELS.HIGH, message: alert.betweenHighComment };
  }
  if (
    alert.lowMax !== null &&
    alert.lowMax !== undefined &&
    reading.value <= Number(alert.lowMax)
  ) {
    return { level: ALERT_LEVELS.LOW_MIN, message: alert.lowMinComment };
  }
  if (
    alert.lowMin !== null &&
    alert.lowMin !== undefined &&
    reading.value <= Number(alert.lowMin)
  ) {
    return { level: ALERT_LEVELS.LOW, message: alert.betweenLowComment };
  }

  return null;
}

export function buildAlertChanges(readings) {
  const alerts = [];
  const normalLiveReadings = [];

  for (const reading of readings) {
    const result = evaluateAlert(reading);
    if (result) {
      alerts.push({
        observedAt: reading.observedAt,
        deviceNodeId: reading.deviceNodeId,
        alertLevel: result.level,
        triggerValue: reading.value,
        message: result.message ?? null,
        status:
          reading.payloadType === PAYLOAD_TYPES.LIVE ? ALERT_STATUS.ACTIVE : ALERT_STATUS.RESOLVED
      });
    } else if (
      reading.payloadType === PAYLOAD_TYPES.LIVE &&
      reading.alert.enabled &&
      typeof reading.value === 'number'
    ) {
      normalLiveReadings.push({
        deviceNodeId: reading.deviceNodeId,
        observedAt: reading.observedAt
      });
    }
  }

  return { alerts, normalLiveReadings };
}
