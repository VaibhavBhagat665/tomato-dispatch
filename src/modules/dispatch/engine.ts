import { uuidv7 } from '../../common/ids.js';
import { withTxRetry, type DbClient } from '../../db/tx.js';
import { addEvent } from '../orders/service.js';
import { nearestFreshRiders, withCapacity, radiusSteps, type Candidate } from './candidates.js';
import { enqueueOfferExpiry } from './queue.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';
import type Redis from 'ioredis';

interface Order {
  id: string;
  status: string;
  rider_id: string | null;
  pickup_lat: number;
  pickup_lng: number;
  drop_lat: number;
  drop_lng: number;
  dispatch_cycle: number;
  surge_multiplier: number;
  created_at: Date;
}

export async function dispatchTick(
  pool: PgPool,
  redis: Redis,
  config: Config,
  orderId: string
): Promise<void> {
  // 1. Snapshot (no locks)
  const orderResult = await pool.query<Order>(
    'SELECT * FROM orders WHERE id = $1',
    [orderId]
  );

  if (orderResult.rows.length === 0) return;
  const order = orderResult.rows[0];

  if (order.status !== 'READY' || order.rider_id) return;

  // 2. Who already had a turn or declined recently
  const triedResult = await pool.query<{ rider_id: string }>(
    `SELECT rider_id FROM offers 
     WHERE order_id = $1 AND (cycle = $2 OR
       (status = 'DECLINED' AND resolved_at > now() - interval '60 seconds'))`,
    [orderId, order.dispatch_cycle]
  );

  const tried = new Set(triedResult.rows.map((r) => r.rider_id));

  // 3. Find nearest eligible riders
  let eligible: Candidate[] = [];
  const surgeFactor = parseFloat(order.surge_multiplier.toString());
  
  for (const km of radiusSteps(config, surgeFactor)) {
    const fresh = await nearestFreshRiders(
      redis,
      order.pickup_lat,
      order.pickup_lng,
      km,
      config
    );
    
    const untried = fresh.filter((c) => !tried.has(c.riderId));
    const withSlots = await withCapacity(pool, untried);
    
    // TODO: batching filter here
    
    eligible = withSlots;
    if (eligible.length > 0) break;
  }

  // 4. Nobody found: schedule retry
  if (eligible.length === 0) {
    await scheduleRetry(pool, order, tried.size > 0);
    return;
  }

  // 5. Reserve slot and create offer
  const offerId = await withTxRetry(pool, async (db) => {
    const lock = await db.maybeOne<Order>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );

    if (!lock || lock.status !== 'READY' || lock.rider_id) return null;

    // Check no live offer exists
    const hasLive = await db.exists(
      "SELECT 1 FROM offers WHERE order_id = $1 AND status IN ('PENDING', 'ACCEPTED')",
      [orderId]
    );

    if (hasLive) return null;

    // Try each candidate (nearest first)
    for (const candidate of eligible) {
      // Try to reserve slot
      const slot = await db.maybeOne<{ id: string }>(
        `UPDATE riders SET slots_used = slots_used + 1
         WHERE id = $1 AND slots_used < capacity RETURNING id`,
        [candidate.riderId]
      );

      if (!slot) continue; // No slot available, try next

      // Create offer
      const offer = await db.one<{ id: string; expires_at: Date }>(
        `INSERT INTO offers (id, order_id, rider_id, cycle, distance_m, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
         RETURNING id, expires_at`,
        [uuidv7(), orderId, candidate.riderId, lock.dispatch_cycle, candidate.distM, config.OFFER_TTL_SEC]
      );

      await db.none(
        `UPDATE orders SET dispatch_state = 'OFFERED', next_dispatch_at = $2, updated_at = now()
         WHERE id = $1`,
        [orderId, offer.expires_at]
      );

      await addEvent(db, orderId, 'OFFER_CREATED', null, null, null, {
        offer_id: offer.id,
        rider_id: candidate.riderId,
        distance_m: candidate.distM,
      });

      return offer.id;
    }

    // All candidates exhausted, schedule retry
    await db.none(
      `UPDATE orders SET next_dispatch_at = now() + make_interval(secs => 1), updated_at = now()
       WHERE id = $1`,
      [orderId]
    );

    return null;
  });

  // 6. Arm expiry timer
  if (offerId) {
    await enqueueOfferExpiry(offerId, config.OFFER_TTL_SEC * 1000);
  }
}

async function scheduleRetry(pool: PgPool, order: Order, startNewCycle: boolean): Promise<void> {
  const client = await pool.connect();
  try {
    if (startNewCycle) {
      await client.query(
        `UPDATE orders SET dispatch_cycle = dispatch_cycle + 1, 
         next_dispatch_at = now() + interval '2 seconds', updated_at = now()
         WHERE id = $1`,
        [order.id]
      );
    } else {
      const waitedSec = Date.now() / 1000 - new Date(order.created_at).getTime() / 1000;
      const giveUpSec = 600; // DISPATCH_GIVEUP_SEC

      if (waitedSec > giveUpSec) {
        await client.query(
          `UPDATE orders SET dispatch_state = 'EXHAUSTED',
           next_dispatch_at = now() + interval '30 seconds', updated_at = now()
           WHERE id = $1`,
          [order.id]
        );
      } else {
        await client.query(
          `UPDATE orders SET next_dispatch_at = now() + interval '2 seconds', updated_at = now()
           WHERE id = $1`,
          [order.id]
        );
      }
    }
  } finally {
    client.release();
  }
}
