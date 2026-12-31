import mysql from 'mysql2/promise';

export function createMySqlPool(config) {
  const url = new URL(config.MYSQL_URL);
  return mysql.createPool({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    waitForConnections: true,
    connectionLimit: config.MYSQL_POOL_MAX,
    maxIdle: config.MYSQL_POOL_MAX,
    idleTimeout: 60_000,
    enableKeepAlive: true,
    namedPlaceholders: false
  });
}
