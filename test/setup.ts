import { beforeAll, afterAll } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { createRedis } from '../src/redis/clients.js';
import { runMigrations } from '../src/db/migrate.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();
const pool = createPool(config);
const redis = createRedis(config);

beforeAll(async () => {
  // Run migrations before tests
  await runMigrations(pool);
});

afterAll(async () => {
  await pool.end();
  redis.disconnect();
});

export { pool, redis, config };
