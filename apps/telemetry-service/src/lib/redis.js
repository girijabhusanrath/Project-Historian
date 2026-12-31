import { createClient } from 'redis';

export async function createRedisClients(config, logger) {
  const command = createClient({ url: config.REDIS_URL });
  const publisher = command.duplicate();
  const subscriber = command.duplicate();

  for (const client of [command, publisher, subscriber]) {
    client.on('error', (error) => logger.error({ err: error }, 'Redis client error'));
  }

  await Promise.all([command.connect(), publisher.connect(), subscriber.connect()]);
  return { command, publisher, subscriber };
}

export async function closeRedisClients(clients) {
  await Promise.all(
    Object.values(clients).map(async (client) => {
      if (client.isOpen) await client.quit();
    })
  );
}
