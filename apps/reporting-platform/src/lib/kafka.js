import { Kafka, logLevel } from 'kafkajs';

const levels = {
  fatal: logLevel.ERROR,
  error: logLevel.ERROR,
  warn: logLevel.WARN,
  info: logLevel.INFO,
  debug: logLevel.DEBUG,
  trace: logLevel.DEBUG
};

export function createKafka(config, logger) {
  return new Kafka({
    clientId: config.KAFKA_CLIENT_ID,
    brokers: config.KAFKA_BROKERS,
    logLevel: levels[config.LOG_LEVEL],
    logCreator: () => ({ namespace, level, label, log }) => {
      logger.debug({ kafka: { namespace, level, label, ...log } }, 'Kafka event');
    }
  });
}

export function createProducer(kafka) {
  return kafka.producer({
    idempotent: true,
    allowAutoTopicCreation: false,
    retry: { retries: 12 }
  });
}

export function createConsumer(kafka, groupId) {
  return kafka.consumer({
    groupId,
    allowAutoTopicCreation: false,
    retry: { retries: 12 }
  });
}
