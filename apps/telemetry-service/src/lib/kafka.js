import { CompressionTypes, Kafka, logLevel } from 'kafkajs';
import { KAFKA_TOPICS } from '@historian/shared/contracts';

const KAFKA_LOG_LEVELS = {
  fatal: logLevel.ERROR,
  error: logLevel.ERROR,
  warn: logLevel.WARN,
  info: logLevel.INFO,
  debug: logLevel.DEBUG,
  trace: logLevel.DEBUG
};

export function createKafkaClients(config, logger) {
  const kafka = new Kafka({
    clientId: config.KAFKA_CLIENT_ID,
    brokers: config.KAFKA_BROKERS,
    logLevel: KAFKA_LOG_LEVELS[config.LOG_LEVEL],
    logCreator:
      () =>
      ({ namespace, level, label, log }) => {
        logger.debug({ kafka: { namespace, level, label, ...log } }, 'Kafka client event');
      },
    retry: { initialRetryTime: 300, retries: 12, maxRetryTime: 30_000 }
  });

  return {
    producer: kafka.producer({
      idempotent: true,
      allowAutoTopicCreation: false,
      retry: { retries: 12 }
    }),
    consumer: kafka.consumer({
      groupId: config.KAFKA_GROUP_ID,
      allowAutoTopicCreation: false,
      sessionTimeout: 45_000,
      heartbeatInterval: 3_000,
      retry: { retries: 12 }
    }),
    compression: CompressionTypes.GZIP,
    topics: KAFKA_TOPICS
  };
}

export async function connectKafka(clients) {
  await Promise.all([clients.producer.connect(), clients.consumer.connect()]);
}

export async function disconnectKafka(clients) {
  await Promise.allSettled([clients.consumer.disconnect(), clients.producer.disconnect()]);
}
