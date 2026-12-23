import type { Job } from 'bullmq';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';
import type Redis from 'ioredis';
import { dispatchTick } from './engine.js';
import { expireOffer } from './offers.js';
import type { DispatchJob } from './queue.js';

export function createDispatchProcessor(pool: PgPool, redis: Redis, config: Config) {
  return async (job: Job<DispatchJob>): Promise<void> => {
    if (job.name === 'tick' && job.data.orderId) {
      await dispatchTick(pool, redis, config, job.data.orderId);
    } else if (job.name === 'expire' && job.data.offerId) {
      await expireOffer(pool, job.data.offerId);
    }
  };
}

// Database sweeper: runs every 1s to catch missed jobs
export async function startDispatchSweeper(
  pool: PgPool,
  redis: Redis,
  config: Config,
  enqueue: (orderId: string) => Promise<void>
): Promise<NodeJS.Timeout> {
  const sweep = async () => {
    try {
      // Orders waiting for offers
      const orders = await pool.query<{ id: string }>(
        `SELECT id FROM orders 
         WHERE status = 'READY' AND rider_id IS NULL
           AND dispatch_state IN ('QUEUED', 'EXHAUSTED')
           AND next_dispatch_at <= now()
         ORDER BY ready_at LIMIT 200`
      );

      for (const order of orders.rows) {
        await enqueue(order.id);
      }

      // Expired offers
      const offers = await pool.query<{ id: string }>(
        `SELECT id FROM offers
         WHERE status = 'PENDING' AND expires_at <= now()
         ORDER BY expires_at LIMIT 200`
      );

      for (const offer of offers.rows) {
        await expireOffer(pool, offer.id);
      }
    } catch (err) {
      console.error('Dispatch sweeper error:', err);
    }
  };

  const interval = setInterval(sweep, 1000);
  sweep(); // Run immediately
  return interval;
}
