import { createHash } from 'node:crypto';
import { uuidv7 } from '../../common/ids.js';
import { badRequest, notFound, conflict, unprocessable, forbidden } from '../../common/errors.js';
import { 
  toSnakeCase, 
  normalizeItems, 
  extractRestaurantId, 
  extractDeliveryLocation,
  extractCoordinates 
} from '../../common/tolerant.js';
import { TRANSITIONS, TS_COLUMN, canTransition, isAllowedRole } from './state-machine.js';
import type { User } from '../../common/auth.js';
import type { DbClient } from '../../db/tx.js';
import type { Config } from '../../config.js';

export interface Order {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: string;
  payment_status: string;
  total_minor: number;
  currency: string;
  items: any[];
  pickup_lat: number;
  pickup_lng: number;
  drop_lat: number;
  drop_lng: number;
  idempotency_key: string | null;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  promised_at: Date | null;
  surge_multiplier: number;
  batch_id: string | null;
}

function stableStringify(obj: any): string {
  if (obj === null) return 'null';
  if (typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
  const keys = Object.keys(obj).sort();
  const pairs = keys.map(k => `"${k}":${stableStringify(obj[k])}`);
  return '{' + pairs.join(',') + '}';
}

function hashRequest(normalized: any): string {
  return createHash('sha256').update(stableStringify(normalized)).digest('hex');
}

export async function addEvent(
  db: DbClient,
  orderId: string,
  type: string,
  fromStatus: string | null,
  toStatus: string | null,
  actor: User | null,
  data: any = {}
): Promise<void> {
  await db.none(
    `INSERT INTO order_events (order_id, type, from_status, to_status, actor_id, actor_role, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orderId, type, fromStatus, toStatus, actor?.id, actor?.role, JSON.stringify(data)]
  );
}

export async function createOrder(
  db: DbClient,
  rawBody: any,
  customer: User,
  config: Config
): Promise<Order> {
  const body = toSnakeCase(rawBody);

  // Extract fields
  const restaurantId = extractRestaurantId(body);
  const items = normalizeItems(body.items || []);
  
  // Calculate total
  const computedTotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const clientTotal = body.total || body.amount || 0;
  const totalMinor = Math.round((computedTotal > 0 ? computedTotal : clientTotal) * 100);

  if (totalMinor <= 0) {
    throw badRequest('VALIDATION_ERROR', 'Total must be positive');
  }

  // Get restaurant location
  const restaurant = await db.maybeOne<{ home_lat: number; home_lng: number }>(
    'SELECT home_lat, home_lng FROM users WHERE id = $1',
    [restaurantId]
  );

  let pickupLat: number;
  let pickupLng: number;

  if (restaurant?.home_lat && restaurant?.home_lng) {
    pickupLat = restaurant.home_lat;
    pickupLng = restaurant.home_lng;
  } else if (body.pickup) {
    const coords = extractCoordinates(body.pickup);
    if (!coords) throw badRequest('VALIDATION_ERROR', 'Invalid pickup location');
    pickupLat = coords.lat;
    pickupLng = coords.lng;
  } else {
    throw badRequest('VALIDATION_ERROR', 'Restaurant has no location and no pickup provided');
  }

  // Get customer home location for fallback
  const customerData = await db.maybeOne<{ home_lat: number; home_lng: number }>(
    'SELECT home_lat, home_lng FROM users WHERE id = $1',
    [customer.id]
  );

  const dropoff = extractDeliveryLocation(body, customerData?.home_lat, customerData?.home_lng);

  // Idempotency
  const idempotencyKey = body.idempotency_key || null;
  const normalized = {
    restaurant_id: restaurantId,
    items,
    total_minor: totalMinor,
    pickup: { lat: pickupLat, lng: pickupLng },
    drop: { lat: dropoff.lat, lng: dropoff.lng },
  };
  const requestHash = hashRequest(normalized);

  const id = uuidv7();

  const result = await db.query<Order>(
    `INSERT INTO orders (id, customer_id, restaurant_id, total_minor, items, 
      pickup_lat, pickup_lng, drop_lat, drop_lng, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [id, customer.id, restaurantId, totalMinor, JSON.stringify(items),
     pickupLat, pickupLng, dropoff.lat, dropoff.lng, idempotencyKey, requestHash]
  );

  if (result.rows.length > 0) {
    // New order created
    const order = result.rows[0];
    await addEvent(db, order.id, 'ORDER_PLACED', null, 'PLACED', customer);
    return order;
  } else {
    // Conflict: idempotency key already used
    const existing = await db.one<Order>(
      'SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2',
      [customer.id, idempotencyKey]
    );

    if (existing.request_hash !== requestHash) {
      throw unprocessable('IDEMPOTENCY_KEY_REUSED', 'Idempotency key reused with different body');
    }

    return existing;
  }
}

export function isRelated(actor: User, order: Order): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role === 'customer' && actor.id === order.customer_id) return true;
  if (actor.role === 'restaurant' && actor.id === order.restaurant_id) return true;
  if (actor.role === 'rider' && actor.id === order.rider_id) return true;
  return false;
}

export function assertRelated(actor: User, order: Order): void {
  if (!isRelated(actor, order)) {
    throw forbidden('Not related to this order');
  }
}

export async function markQueued(db: DbClient, orderId: string): Promise<void> {
  await db.none(
    `UPDATE orders SET dispatch_state = 'QUEUED', next_dispatch_at = now()
     WHERE id = $1`,
    [orderId]
  );
}

export async function cancelPendingOffers(db: DbClient, orderId: string): Promise<void> {
  await db.none(
    `WITH c AS (
       UPDATE offers SET status = 'CANCELLED', resolved_at = now()
       WHERE order_id = $1 AND status = 'PENDING' RETURNING rider_id
     )
     UPDATE riders r SET slots_used = r.slots_used - 1
     FROM c WHERE r.id = c.rider_id`,
    [orderId]
  );
}

export async function releaseAssignedSlot(db: DbClient, order: Order): Promise<void> {
  if (order.rider_id && (order.status === 'READY' || order.status === 'PICKED_UP')) {
    await db.none(
      'UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1',
      [order.rider_id]
    );
  }
}

export async function refundIfPaid(db: DbClient, order: Order): Promise<void> {
  if (order.payment_status === 'PAID') {
    await db.none(
      `UPDATE orders SET payment_status = 'REFUNDED' WHERE id = $1`,
      [order.id]
    );
    await addEvent(db, order.id, 'REFUND_ISSUED', null, null, null);
  }
}

export function toOrderJson(order: Order, extras?: any): any {
  const total = order.total_minor / 100;
  const result: any = {
    id: order.id,
    status: order.status,
    total,
    total_minor: order.total_minor,
    currency: order.currency,
    payment_status: order.payment_status,
    restaurant_id: order.restaurant_id,
    customer_id: order.customer_id,
    rider_id: order.rider_id,
    rider: order.rider_id ? extras?.rider || null : null,
    items: order.items,
    pickup: { lat: order.pickup_lat, lng: order.pickup_lng },
    dropoff: { lat: order.drop_lat, lng: order.drop_lng },
    surge_multiplier: parseFloat(order.surge_multiplier.toString()),
    batch_id: order.batch_id,
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
  };

  // Add timestamps
  if (order.paid_at) result.paid_at = order.paid_at.toISOString();
  if (order.accepted_at) result.accepted_at = order.accepted_at.toISOString();
  if (order.ready_at) result.ready_at = order.ready_at.toISOString();
  if (order.assigned_at) result.assigned_at = order.assigned_at.toISOString();
  if (order.picked_up_at) result.picked_up_at = order.picked_up_at.toISOString();
  if (order.delivered_at) result.delivered_at = order.delivered_at.toISOString();
  if (order.cancelled_at) result.cancelled_at = order.cancelled_at.toISOString();
  if (order.promised_at) result.promised_at = order.promised_at.toISOString();

  // ETA and lateness
  if (extras?.eta_seconds !== undefined) {
    result.eta = extras.eta_seconds / 60;
    result.eta_minutes = extras.eta_seconds / 60;
    result.eta_seconds = extras.eta_seconds;
    if (extras.eta_seconds > 0) {
      const etaAt = new Date(Date.now() + extras.eta_seconds * 1000);
      result.eta_at = etaAt.toISOString();
    }
  }

  if (order.promised_at) {
    const now = new Date();
    const isLate = order.status !== 'DELIVERED' && order.status !== 'CANCELLED'
      ? now > order.promised_at
      : order.delivered_at ? order.delivered_at > order.promised_at : false;
    result.is_late = isLate;
  }

  // Timeline
  const timeline: any[] = [];
  if (order.created_at) timeline.push({ status: 'PLACED', at: order.created_at.toISOString() });
  if (order.accepted_at) timeline.push({ status: 'ACCEPTED', at: order.accepted_at.toISOString() });
  if (order.ready_at) timeline.push({ status: 'READY', at: order.ready_at.toISOString() });
  if (order.picked_up_at) timeline.push({ status: 'PICKED_UP', at: order.picked_up_at.toISOString() });
  if (order.delivered_at) timeline.push({ status: 'DELIVERED', at: order.delivered_at.toISOString() });
  if (order.cancelled_at) timeline.push({ status: 'CANCELLED', at: order.cancelled_at.toISOString() });
  result.timeline = timeline;

  return result;
}
