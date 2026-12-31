import pg from 'pg';

export function createPostgresPool(config) {
  const pool = new pg.Pool({
    connectionString: config.POSTGRES_URL,
    max: config.POSTGRES_POOL_MAX,
    ssl: config.postgresSsl,
    application_name: config.KAFKA_CLIENT_ID,
    options: '-c TimeZone=Asia/Kolkata',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    maxLifetimeSeconds: 1_800
  });

  pool.on('error', () => {});

  return pool;
}

export async function withTransaction(pool, operation) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
