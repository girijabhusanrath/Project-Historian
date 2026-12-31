import pg from 'pg';

export function createPostgresPool(config) {
  const pool = new pg.Pool({
    connectionString: config.POSTGRES_URL,
    max: config.POSTGRES_POOL_MAX,
    ssl: config.postgresSsl,
    application_name: 'historian-application-api',
    options: '-c TimeZone=Asia/Kolkata',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    maxLifetimeSeconds: 1_800
  });
  pool.on('error', () => {});
  return pool;
}
