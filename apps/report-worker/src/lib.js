import pg from 'pg';
import { Kafka, logLevel } from 'kafkajs';

const kafkaLevels = {
  fatal: logLevel.ERROR,
  error: logLevel.ERROR,
  warn: logLevel.WARN,
  info: logLevel.INFO,
  debug: logLevel.DEBUG,
  trace: logLevel.DEBUG
};

export function createPostgresPool(config) {
  return new pg.Pool({
    connectionString: config.POSTGRES_URL,
    max: config.POSTGRES_POOL_MAX,
    ssl: config.postgresSsl,
    application_name: config.KAFKA_CLIENT_ID,
    options: '-c TimeZone=Asia/Kolkata',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
}

export function createConsumer(config, logger) {
  const kafka = new Kafka({
    clientId: config.KAFKA_CLIENT_ID,
    brokers: config.KAFKA_BROKERS,
    logLevel: kafkaLevels[config.LOG_LEVEL],
    logCreator:
      () =>
      ({ namespace, level, label, log }) =>
        logger.debug({ kafka: { namespace, level, label, ...log } }, 'Kafka event')
  });
  return kafka.consumer({
    groupId: config.KAFKA_GROUP_ID,
    allowAutoTopicCreation: false,
    retry: { retries: 12 }
  });
}
