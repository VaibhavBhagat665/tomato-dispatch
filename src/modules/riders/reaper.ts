import { redisKeys } from '../../redis/keys.js';
import { enqueueDispatchTick } from '../dispatch/queue.js';
import { addEvent } from '../orders/service.js';
import { withTx } from '../../db/tx.js';
import type Redis from 'ioredis';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';

export async function startOfflineReaper(
  pool: PgPool,
  redis: Redis,
  config: Config
): Promise<NodeJS.Timeout> {
  const reap = async () => {
    try {
      // Try to acquire lock
      const locked = await redis.set(
        redisKeys.reaperLock,
        Date.now().toString(),
        'PX',
        4000,
        'NX'
      );

      if (!locked) return;

      const cutoffMs = Date.now() - config.RIDER_OFFLINE_AFTER_SEC * 1000;

      // Find stale riders
      const staleIds = await redis.eval(
        `local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', '(' .. ARGV[1], 'LIMIT', 0, ARGV[2])
         for _, id in ipairs(ids) do
           redis.call('ZREM', KEYS[1], id)
           redis.call('ZREM', KEYS[2], id)
           redis.call('DEL', 'rider:' .. id .. ':loc')
         end
         return ids`,
        2,
        redisKeys.seenRiders,
        redisKeys.geoRiders,
        cutoffMs,
        100
      ) as string[];

      if (staleIds.length === 0) return;

      // Update status in DB
      await pool.query(
        `UPDATE riders SET status = 'OFFLINE' WHERE id = ANY($1) AND status = 'ONLINE'`,
        [staleIds]
      );

      // Handle pending offers and assigned orders
      for (const riderId of staleIds) {
        await handleOfflineRider(pool, riderId);
      }
    } catch (err) {
      console.error('Offline reaper error:', err);
    }
  };

  const interval = setInterval(reap, 5000);
  reap(); // Run immediately
  return interval;
}

async function handleOfflineRider(pool: PgPool, riderId: string): Promise<void> {
  // Expire pending offers
  const offers = await pool.query<{ id: string; order_id: string }>(
    `SELECT id, order_id FROM offers WHERE rider_id = $1 AND status = 'PENDING'`,
    [riderId]
  );

  for (const offer of offers.rows) {
    await withTx(pool, async (db) => {
      await db.none(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [offer.order_id]);
      
      const updated = await db.maybeOne(
        `UPDATE offers SET status = 'EXPIRED', resolved_at = now()
         WHERE id = $1 AND status = 'PENDING' RETURNING rider_id`,
        [offer.id]
      );

      if (updated) {
        await db.none('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [riderId]);
        await db.none(
          `UPDATE orders SET dispatch_state = 'QUEUED', next_dispatch_at = now()
           WHERE id = $1 AND status = 'READY' AND rider_id IS NULL`,
          [offer.order_id]
        );
        await addEvent(db, offer.order_id, 'OFFER_EXPIRED', null, null, null, {
          offer_id: offer.id,
          reason: 'rider_offline',
        });
      }
    });

    await enqueueDispatchTick(offer.order_id);
  }

  // Unassign READY orders (not picked up yet)
  const readyOrders = await pool.query<{ id: string }>(
    `SELECT id FROM orders WHERE rider_id = $1 AND status = 'READY'`,
    [riderId]
  );

  for (const order of readyOrders.rows) {
    await withTx(pool, async (db) => {
      await db.none(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [order.id]);
      
      await db.none(
        `UPDATE offers SET status = 'CANCELLED', resolved_at = now()
         WHERE order_id = $1 AND status = 'ACCEPTED'`,
        [order.id]
      );

      const updated = await db.maybeOne(
        `UPDATE orders SET rider_id = NULL, assigned_at = NULL, 
         dispatch_state = 'QUEUED', dispatch_cycle = dispatch_cycle + 1,
         next_dispatch_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'READY' AND rider_id = $2 RETURNING id`,
        [order.id, riderId]
      );

      if (updated) {
        await db.none('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [riderId]);
        await addEvent(db, order.id, 'REASSIGNED', null, null, null, {
          reason: 'RIDER_OFFLINE',
          previous_rider_id: riderId,
        });
      }
    });

    await enqueueDispatchTick(order.id);
  }

  // Add RIDER_OFFLINE event to PICKED_UP orders (don't reassign)
  const pickedUpOrders = await pool.query<{ id: string }>(
    `SELECT id FROM orders WHERE rider_id = $1 AND status = 'PICKED_UP'`,
    [riderId]
  );

  for (const order of pickedUpOrders.rows) {
    await withTx(pool, async (db) => {
      await addEvent(db, order.id, 'RIDER_OFFLINE', null, null, null, {
        rider_id: riderId,
      });
    });
  }
}
