import { randomUUID } from 'node:crypto';
import { KAFKA_TOPICS, makePlantTelemetryKey } from '@historian/shared';
import {
  assertPayloadMatchesPlantRoute,
  makeTelemetryEnvelope,
  splitPayloadIntoEvents,
  validateIncomingPayload
} from '../services/normalizer.js';

export async function registerIngestRoutes(app, { kafka, metrics }) {
  app.post(
    '/api/v1/ingest/:plantSlug',
    {
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        tags: ['ingestion'],
        summary: 'Accept an unauthenticated OPC telemetry payload for one routed plant',
        response: {
          202: {
            type: 'object',
            properties: {
              requestId: { type: 'string' },
              plantName: { type: 'string' },
              acceptedDeviceEvents: { type: 'integer' }
            }
          }
        }
      }
    },
    async (request, reply) => {
      const payload = validateIncomingPayload(request.body);
      const requestId = request.id || randomUUID();
      const plantName = assertPayloadMatchesPlantRoute(payload, request.params.plantSlug);
      const deviceEvents = splitPayloadIntoEvents(payload, requestId);
      const envelope = makeTelemetryEnvelope({ payload, requestId, plantName });

      await kafka.producer.send({
        topic: KAFKA_TOPICS.TELEMETRY,
        acks: -1,
        compression: kafka.compression,
        messages: [
          {
            key: makePlantTelemetryKey(plantName),
            value: JSON.stringify(envelope),
            headers: {
              schemaVersion: String(envelope.schemaVersion),
              requestId
            }
          }
        ]
      });

      metrics.ingestEvents.inc();
      return reply.code(202).send({
        requestId,
        plantName,
        acceptedDeviceEvents: deviceEvents.length
      });
    }
  );
}
