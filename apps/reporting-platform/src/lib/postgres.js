import pg from 'pg';

export function createPostgresPool(config, applicationName = 'historian-report-platform') {
  return new pg.Pool({
    connectionString: config.POSTGRES_URL,
    max: config.POSTGRES_POOL_MAX,
    ssl: config.postgresSsl,
    application_name: applicationName,
    options: '-c TimeZone=Asia/Kolkata',
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
}

export async function inTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
