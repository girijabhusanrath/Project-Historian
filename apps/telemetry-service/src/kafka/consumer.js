import { KAFKA_TOPICS } from '@historian/shared/contracts';
import {
  assertPayloadMatchesPlantRoute,
  splitPayloadIntoEvents,
  validateIncomingPayload
} from '../services/normalizer.js';

function parseKafkaEnvelope(message) {
  if (!message.value) throw new Error('Kafka record has no payload');
  const envelope = JSON.parse(message.value.toString('utf8'));
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.schemaVersion !== 1 ||
    typeof envelope.requestId !== 'string' ||
    typeof envelope.plantName !== 'string' ||
    !envelope.payload ||
    typeof envelope.payload !== 'object'
  ) {
    throw new Error('Kafka record does not match telemetry payload envelope contract');
  }

  const payload = validateIncomingPayload(envelope.payload);
  assertPayloadMatchesPlantRoute(payload, envelope.plantName);
  return splitPayloadIntoEvents(payload, envelope.requestId);
}

async function sendDeadLetter(producer, compression, message, error, context) {
  await producer.send({
    topic: KAFKA_TOPICS.DEAD_LETTER,
    compression,
    acks: -1,
    messages: [
      {
        key: message.key ?? undefined,
        value: JSON.stringify({
          failedAt: new Date().toISOString(),
          reason: error.message,
          context,
          originalValue: message.value?.toString('utf8') ?? null
        })
      }
    ]
  });
}

export async function startTelemetryConsumer({ kafka, processor, logger, metrics }) {
  await kafka.consumer.subscribe({ topic: KAFKA_TOPICS.TELEMETRY, fromBeginning: false });

  await kafka.consumer.run({
    autoCommit: false,
    partitionsConsumedConcurrently: 8,
    eachBatchAutoResolve: false,
    eachBatch: async ({
      batch,
      resolveOffset,
      heartbeat,
      isRunning,
      isStale,
      commitOffsetsIfNecessary
    }) => {
      const prepared = [];
      const processedMessages = [];

      for (const message of batch.messages) {
        if (!isRunning() || isStale()) break;
        try {
          const events = parseKafkaEnvelope(message);
          const readings = await processor.prepare(events);
          prepared.push(...readings);
          processedMessages.push(message);
        } catch (error) {
          logger.warn(
            { err: error, topic: batch.topic, partition: batch.partition, offset: message.offset },
            'Sending non-recoverable telemetry record to dead-letter topic'
          );
          await sendDeadLetter(kafka.producer, kafka.compression, message, error, {
            topic: batch.topic,
            partition: batch.partition,
            offset: message.offset
          });
          processedMessages.push(message);
          metrics.deadLettered.inc();
        }
      }

      if (prepared.length) await processor.processReadings(prepared, processedMessages.length);

      for (const message of processedMessages) {
        resolveOffset(message.offset);
        await heartbeat();
      }
      await commitOffsetsIfNecessary();
    }
  });
}
