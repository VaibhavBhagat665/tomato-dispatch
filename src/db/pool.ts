import pg from 'pg';
import type { Config } from '../config.js';

const { Pool } = pg;

export function createPool(config: Config) {
  const url = new URL(config.DATABASE_URL);
  const isRender = url.hostname.endsWith('.render.com');

  return new Pool({
    connectionString: config.DATABASE_URL,
    max: config.PG_POOL_MAX,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    ssl: isRender ? { rejectUnauthorized: false } : undefined,
    options: '-c statement_timeout=5000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=10000',
  });
}

export type PgPool = pg.Pool;
export type PgClient = pg.PoolClient;
