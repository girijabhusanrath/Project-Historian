import { createClient } from 'redis';

export async function createRedisClient(config, logger) {
  const client = createClient({ url: config.REDIS_URL });
  client.on('error', (error) => logger.error({ err: error }, 'Redis client error'));
  await client.connect();
  return client;
}
