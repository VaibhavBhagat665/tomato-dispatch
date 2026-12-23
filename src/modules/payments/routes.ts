import type { FastifyInstance } from 'fastify';
import { badRequest, notFound, unprocessable } from '../../common/errors.js';
import { verifySignature } from './verify.js';
import { withTx } from '../../db/tx.js';
import { addEvent } from '../orders/service.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';
import { uuidv7 } from '../../common/ids.js';

export async function paymentRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;
  const config = (app as any).config as Config;

  // Register webhook with custom parser to keep raw body
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
      (req as any).rawBody = body;
      done(null, body);
    });

    scope.post('/api/payments/webhook', { bodyLimit: 65536 }, async (request, reply) => {
      const rawBody = (request as any).rawBody as Buffer;
      const signature = request.headers['x-signature'] as string | undefined;

      // Verify signature
      const nowSec = Math.floor(Date.now() / 1000);
      verifySignature(signature, rawBody, config.WEBHOOK_SECRET, nowSec, config.WEBHOOK_TOLERANCE_SEC);

      // Parse body
      let event: any;
      try {
        event = JSON.parse(rawBody.toString('utf-8'));
      } catch (err) {
        throw badRequest('WEBHOOK_PAYLOAD_INVALID', 'Invalid JSON');
      }

      if (!event.id || !event.type || !event.data?.order_id || event.data?.amount === undefined) {
        throw badRequest('WEBHOOK_PAYLOAD_INVALID', 'Missing required fields');
      }

      const { id: eventId, type, data } = event;
      const { order_id: orderId, amount } = data;

      const result = await withTx(pool, async (db) => {
        // Try to claim event
        const claim = await db.query(
          `INSERT INTO webhook_events (id, type, order_id, outcome, payload)
           VALUES ($1, $2, $3, 'APPLIED', $4)
           ON CONFLICT (id) DO NOTHING RETURNING id`,
          [eventId, type, orderId, event]
        );

        if (claim.rows.length === 0) {
          // Duplicate
          return { received: true, duplicate: true };
        }

        if (type !== 'payment.succeeded') {
          await db.none(`UPDATE webhook_events SET outcome = 'IGNORED' WHERE id = $1`, [eventId]);
          return { received: true, ignored: true };
        }

        // Lock order
        const order = await db.maybeOne<any>(
          'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
          [orderId]
        );

        if (!order) {
          // Order not found - rollback so provider can retry
          throw notFound('ORDER_NOT_FOUND', 'Order not found');
        }

        // Check amount matches
        const amountMinor = order.total_minor;
        const amountMajor = amountMinor / 100;
        const amountMatches = amount === amountMinor || amount === amountMajor;

        if (!amountMatches) {
          throw unprocessable(
            'PAYMENT_AMOUNT_MISMATCH',
            `Expected ${amountMinor} minor units or ${amountMajor} major units, got ${amount}`
          );
        }

        // Apply payment
        if (order.payment_status === 'PAID') {
          // Already paid
          return { received: true, duplicate: false, order_id: orderId, payment_status: 'PAID' };
        }

        if (order.status === 'CANCELLED') {
          // Order cancelled - mark as refunded
          await db.none(
            `INSERT INTO payments (id, order_id, status, amount_minor, provider_event_id)
             VALUES ($1, $2, 'SUCCEEDED', $3, $4)`,
            [uuidv7(), orderId, amountMinor, eventId]
          );
          await db.none(
            `UPDATE orders SET payment_status = 'REFUNDED' WHERE id = $1`,
            [orderId]
          );
          await addEvent(db, orderId, 'REFUND_ISSUED', null, null, null);
          return { received: true, duplicate: false, order_id: orderId, payment_status: 'REFUNDED' };
        }

        // Mark as paid
        await db.none(
          `INSERT INTO payments (id, order_id, status, amount_minor, provider_event_id)
           VALUES ($1, $2, 'SUCCEEDED', $3, $4)`,
          [uuidv7(), orderId, amountMinor, eventId]
        );
        await db.none(
          `UPDATE orders SET payment_status = 'PAID', paid_at = now() WHERE id = $1`,
          [orderId]
        );
        await addEvent(db, orderId, 'PAYMENT_SUCCEEDED', null, null, null);

        return { received: true, duplicate: false, order_id: orderId, payment_status: 'PAID' };
      });

      reply.send(result);
    });
  });
}
