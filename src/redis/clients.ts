import Redis from 'ioredis';
import type { Config } from '../config.js';

export function createRedis(config: Config): Redis {
  return new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    lazyConnect: false,
  });
}

export function createRedisSub(config: Config): Redis {
  return new Redis(config.REDIS_URL, {
    lazyConnect: false,
  });
}
