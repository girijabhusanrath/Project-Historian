import { PAYLOAD_TYPES } from '@historian/shared';

const LIVE_KEY_PREFIX = 'historian:live:v1';

export function liveDeviceKey(plantId, deviceId) {
  return `${LIVE_KEY_PREFIX}:plant:${plantId}:device:${deviceId}`;
}

export function liveChannel(plantId, deviceId) {
  return `${LIVE_KEY_PREFIX}:channel:${plantId}:${deviceId}`;
}

export class LiveStateService {
  constructor({ command, publisher, logger, staleAfterSeconds }) {
    this.command = command;
    this.publisher = publisher;
    this.logger = logger;
    this.staleAfterSeconds = staleAfterSeconds;
  }

  async applyReadings(readings) {
    const liveReadings = readings.filter((reading) => reading.payloadType === PAYLOAD_TYPES.LIVE);
    const byDevice = Map.groupBy(
      liveReadings,
      (reading) => `${reading.plantId}:${reading.deviceId}`
    );

    for (const deviceReadings of byDevice.values()) {
      if (!deviceReadings.length) continue;
      const first = deviceReadings[0];
      const key = liveDeviceKey(first.plantId, first.deviceId);
      const fields = {};
      const changed = [];

      for (const reading of deviceReadings) {
        const field = String(reading.deviceNodeId);
        const existing = await this.command.hGet(key, field);
        const existingObservedAt = existing ? JSON.parse(existing).observedAt : null;

        if (existingObservedAt && existingObservedAt > reading.observedAt.toISOString()) continue;

        fields[field] = JSON.stringify({
          value: reading.value,
          valueType: typeof reading.value,
          observedAt: reading.observedAt.toISOString(),
          paramName: reading.paramName,
          unit: reading.unit,
          colour: reading.colour
        });
        changed.push(reading);
      }

      if (!changed.length) continue;

      const event = {
        type: 'device-update',
        plantId: first.plantId,
        plantName: first.plantName,
        deviceId: first.deviceId,
        deviceName: first.deviceName,
        changed: changed.map((reading) => ({
          deviceNodeId: reading.deviceNodeId,
          value: reading.value,
          observedAt: reading.observedAt.toISOString(),
          paramName: reading.paramName,
          unit: reading.unit,
          colour: reading.colour
        }))
      };

      const transaction = this.command.multi();
      transaction.hSet(key, fields);
      transaction.publish(liveChannel(first.plantId, first.deviceId), JSON.stringify(event));
      await transaction.exec();
    }
  }

  async getDeviceSnapshot(device) {
    const rawValues = await this.command.hGetAll(liveDeviceKey(device.plantId, device.deviceId));
    const valuesByNodeId = new Map(
      Object.entries(rawValues).map(([deviceNodeId, value]) => [
        Number(deviceNodeId),
        JSON.parse(value)
      ])
    );

    return {
      plantName: device.plantName,
      deviceName: device.deviceName,
      staleAfterSeconds: this.staleAfterSeconds,
      parameters: device.nodes.map((node) => {
        const value = valuesByNodeId.get(node.deviceNodeId);
        return {
          deviceNodeId: node.deviceNodeId,
          paramName: node.paramName,
          unit: node.unit,
          colour: node.colour,
          value: value?.value ?? null,
          observedAt: value?.observedAt ?? null
        };
      })
    };
  }
}
