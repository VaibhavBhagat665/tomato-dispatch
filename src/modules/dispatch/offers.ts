import { withTxRetry, dbNow, type DbClient } from '../../db/tx.js';
import { notFound, conflict } from '../../common/errors.js';
import { addEvent } from '../orders/service.js';
import { enqueueDispatchTick } from './queue.js';
import type { PgPool } from '../../db/pool.js';
import type { User } from '../../common/auth.js';

interface Offer {
  id: string;
  order_id: string;
  rider_id: string;
  status: string;
  expires_at: Date;
}

interface Order {
  id: string;
  status: string;
  rider_id: string | null;
}

export async function expireOffer(
  pool: PgPool,
  offerId: string,
  force = false
): Promise<void> {
  await withTxRetry(pool, async (db) => {
    const f0 = await db.maybeOne<{ order_id: string }>(
      'SELECT order_id FROM offers WHERE id = $1',
      [offerId]
    );

    if (!f0) return;

    // Lock order first
    await db.one('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [f0.order_id]);

    // Update offer
    const f = await db.maybeOne<{ rider_id: string }>(
      `UPDATE offers SET status = 'EXPIRED', resolved_at = now()
       WHERE id = $1 AND status = 'PENDING' AND ($2 OR expires_at <= now())
       RETURNING rider_id`,
      [offerId, force]
    );

    if (!f) return; // Already resolved or not yet due

    // Release slot
    await db.none('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [f.rider_id]);

    // Re-queue order
    await db.none(
      `UPDATE orders SET dispatch_state = 'QUEUED', next_dispatch_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'READY' AND rider_id IS NULL`,
      [f0.order_id]
    );

    await addEvent(db, f0.order_id, 'OFFER_EXPIRED', null, null, null, {
      offer_id: offerId,
      rider_id: f.rider_id,
    });
  });

  // Re-enqueue dispatch (outside transaction)
  // TODO: call enqueueDispatchTick here
}

export async function declineOffer(
  pool: PgPool,
  riderId: string,
  offerId: string,
  actor: User
): Promise<void> {
  await withTxRetry(pool, async (db) => {
    const f0 = await db.maybeOne<{ order_id: string; rider_id: string }>(
      'SELECT order_id, rider_id FROM offers WHERE id = $1',
      [offerId]
    );

    if (!f0 || f0.rider_id !== riderId) {
      throw notFound('OFFER_NOT_FOUND', 'Offer not found');
    }

    await db.one('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [f0.order_id]);

    const f = await db.maybeOne<{ rider_id: string }>(
      `UPDATE offers SET status = 'DECLINED', resolved_at = now()
       WHERE id = $1 AND status = 'PENDING' RETURNING rider_id`,
      [offerId]
    );

    if (!f) {
      throw conflict('OFFER_NOT_PENDING', 'Offer is no longer pending');
    }

    await db.none('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [f.rider_id]);

    await db.none(
      `UPDATE orders SET dispatch_state = 'QUEUED', next_dispatch_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'READY' AND rider_id IS NULL`,
      [f0.order_id]
    );

    await addEvent(db, f0.order_id, 'OFFER_DECLINED', null, null, actor, {
      offer_id: offerId,
    });
  });
}

export async function acceptOffer(
  pool: PgPool,
  riderId: string,
  offerId: string,
  actor: User
): Promise<any> {
  const result = await withTxRetry(pool, async (db) => {
    const f0 = await db.maybeOne<{ order_id: string; rider_id: string }>(
      'SELECT order_id, rider_id FROM offers WHERE id = $1',
      [offerId]
    );

    if (!f0 || f0.rider_id !== riderId) {
      return { err: ['OFFER_NOT_FOUND', 404] };
    }

    const o = await db.one<Order>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [f0.order_id]);
    const f = await db.one<Offer>('SELECT * FROM offers WHERE id = $1 FOR UPDATE', [offerId]);

    // Check if already accepted (idempotent)
    if (f.status === 'ACCEPTED') {
      return { ok: f };
    }

    // Check if expired (by database clock)
    if (f.status === 'PENDING') {
      const now = await dbNow(db);
      if (f.expires_at <= now) {
        // Late accept: expire it inline
        await expireInline(db, f, o);
        return { err: ['OFFER_EXPIRED', 409] };
      }
    }

    if (f.status === 'EXPIRED') {
      return { err: ['OFFER_EXPIRED', 409] };
    }

    if (f.status !== 'PENDING') {
      return { err: ['OFFER_NOT_PENDING', 409] };
    }

    if (o.status !== 'READY' || o.rider_id) {
      return { err: ['ORDER_NO_LONGER_AVAILABLE', 409] };
    }

    // Accept
    await db.none(
      "UPDATE offers SET status = 'ACCEPTED', resolved_at = now() WHERE id = $1",
      [offerId]
    );

    const upd = await db.maybeOne<{ id: string }>(
      `UPDATE orders SET rider_id = $2, dispatch_state = 'ASSIGNED', 
       assigned_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'READY' AND rider_id IS NULL RETURNING id`,
      [o.id, riderId]
    );

    if (!upd) {
      throw new Error('invariant: CAS failed under lock');
    }

    // Slot stays the same (offer slot becomes delivery slot)
    await addEvent(db, o.id, 'RIDER_ASSIGNED', null, null, actor, { offer_id: offerId });

    return { ok: { ...f, status: 'ACCEPTED' } };
  });

  if ('err' in result) {
    const [code, status] = result.err as [string, number];
    throw { statusCode: status, code, message: code };
  }

  return {
    offer_id: result.ok.id,
    order_id: result.ok.order_id,
    rider_id: result.ok.rider_id,
    status: 'ACCEPTED',
    accepted_at: new Date().toISOString(),
  };
}

async function expireInline(db: DbClient, offer: Offer, order: Order): Promise<void> {
  await db.none(
    "UPDATE offers SET status = 'EXPIRED', resolved_at = now() WHERE id = $1",
    [offer.id]
  );
  await db.none('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [offer.rider_id]);
  await db.none(
    `UPDATE orders SET dispatch_state = 'QUEUED', next_dispatch_at = now(), updated_at = now()
     WHERE id = $1`,
    [order.id]
  );
  await addEvent(db, order.id, 'OFFER_EXPIRED', null, null, null, {
    offer_id: offer.id,
    reason: 'late_accept',
  });
}
