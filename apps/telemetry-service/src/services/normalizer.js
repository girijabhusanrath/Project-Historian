import { z } from 'zod';
import { AppError, PAYLOAD_TYPES, epochSecondsToDate } from '@historian/shared';

const tagValueSchema = z.union([z.number().finite(), z.boolean(), z.string().max(10_000)]);
const devicePayloadSchema = z.object({
  timestamp: z.number().int().positive(),
  tags: z
    .record(z.string().min(1), tagValueSchema)
    .refine((tags) => Object.keys(tags).length > 0, 'tags must contain at least one node value')
});

const incomingPayloadSchema = z
  .object({
    [PAYLOAD_TYPES.LIVE]: z
      .record(z.string().min(1), z.record(z.string().min(1), devicePayloadSchema))
      .optional(),
    [PAYLOAD_TYPES.HISTORICAL]: z
      .record(z.string().min(1), z.record(z.string().min(1), devicePayloadSchema))
      .optional()
  })
  .strict()
  .refine((value) => value[PAYLOAD_TYPES.LIVE] || value[PAYLOAD_TYPES.HISTORICAL], {
    message: 'Request must contain opc_data or hist_opc_data.'
  });

export function validateIncomingPayload(payload) {
  const parsed = incomingPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new AppError('Invalid telemetry payload.', {
      statusCode: 400,
      code: 'INVALID_TELEMETRY_PAYLOAD',
      details: parsed.error.issues
    });
  }

  for (const payloadType of Object.values(PAYLOAD_TYPES)) {
    const plants = parsed.data[payloadType];
    if (!plants) continue;

    for (const devices of Object.values(plants)) {
      for (const device of Object.values(devices)) epochSecondsToDate(device.timestamp);
    }
  }

  return parsed.data;
}

export function splitPayloadIntoEvents(payload, requestId) {
  const events = [];

  for (const payloadType of Object.values(PAYLOAD_TYPES)) {
    const plants = payload[payloadType];
    if (!plants) continue;

    for (const [plantName, devices] of Object.entries(plants)) {
      for (const [deviceName, devicePayload] of Object.entries(devices)) {
        events.push({
          schemaVersion: 1,
          requestId,
          payloadType,
          plantName,
          deviceName,
          eventTimeEpochSeconds: devicePayload.timestamp,
          tags: devicePayload.tags,
          receivedAt: new Date().toISOString()
        });
      }
    }
  }

  return events;
}

export function normalisePlantRouteName(value) {
  return value.toLocaleLowerCase('en-US').replaceAll(/[^a-z0-9]/g, '');
}

export function assertPayloadMatchesPlantRoute(payload, plantSlug) {
  const plantNames = new Set();

  for (const payloadType of Object.values(PAYLOAD_TYPES)) {
    for (const plantName of Object.keys(payload[payloadType] ?? {})) plantNames.add(plantName);
  }

  if (plantNames.size !== 1) {
    throw new AppError('A plant ingestion route accepts exactly one plant per JSON payload.', {
      statusCode: 400,
      code: 'MULTI_PLANT_PAYLOAD_NOT_ALLOWED'
    });
  }

  const [plantName] = plantNames;
  if (normalisePlantRouteName(plantName) !== normalisePlantRouteName(plantSlug)) {
    throw new AppError(
      `Payload plant ${plantName} does not match the ingestion route ${plantSlug}.`,
      {
        statusCode: 400,
        code: 'PLANT_ROUTE_MISMATCH'
      }
    );
  }

  return plantName;
}

export function makeTelemetryEnvelope({ payload, requestId, plantName }) {
  return {
    schemaVersion: 1,
    requestId,
    plantName,
    receivedAt: new Date().toISOString(),
    payload
  };
}

export class UnmappedNodeError extends Error {
  constructor({ plantName, deviceName, nodeId }) {
    super(`No configured device_node mapping exists for ${plantName}/${deviceName}/${nodeId}`);
    this.name = 'UnmappedNodeError';
  }
}

export function expandTelemetryEvent(event, configurationRepository) {
  const observedAt = epochSecondsToDate(event.eventTimeEpochSeconds);
  const readings = [];

  for (const [nodeId, value] of Object.entries(event.tags)) {
    const node = configurationRepository.getNode(event.plantName, event.deviceName, nodeId);
    if (!node) {
      throw new UnmappedNodeError({
        plantName: event.plantName,
        deviceName: event.deviceName,
        nodeId
      });
    }

    readings.push({
      ...node,
      payloadType: event.payloadType,
      observedAt,
      value,
      vNum: typeof value === 'number' ? value : null,
      vBool: typeof value === 'boolean' ? value : null,
      vString: typeof value === 'string' ? value : null
    });
  }

  return readings;
}
