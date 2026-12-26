import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../../common/auth.js';
import { notFound, conflict, badRequest } from '../../common/errors.js';
import { normalizeStatus } from '../../common/tolerant.js';
import { withTx } from '../../db/tx.js';
import { TRANSITIONS, TS_COLUMN, canTransition, isAllowedRole } from './state-machine.js';
import {
  createOrder,
  assertRelated,
  toOrderJson,
  addEvent,
  markQueued,
  cancelPendingOffers,
  releaseAssignedSlot,
  refundIfPaid,
  type Order,
} from './service.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';

const createOrderSchema = z.object({
  body: z.any(),
});

const statusSchema = z.object({
  body: z.any(),
});

export async function orderRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;
  const config = (app as any).config as Config;

  // Create order
  app.post(
    '/api/orders',
    {
      schema: createOrderSchema,
      preHandler: [authenticate(config), requireRole('customer')],
    },
    async (request, reply) => {
      const idempotencyKey = request.headers['idempotency-key'] as string | undefined;
      const body = Object.assign({}, request.body, { idempotency_key: idempotencyKey });

      const order = await withTx(pool, async (db) => {
        return await createOrder(db, body, request.user!, config);
      });

      const wasReplayed = idempotencyKey && order.created_at < new Date(Date.now() - 1000);
      if (wasReplayed) {
        reply.header('Idempotent-Replayed', 'true');
      }

      reply.code(201).send(toOrderJson(order));
    }
  );

  // Get order
  app.get(
    '/api/orders/:id',
    { preHandler: [authenticate(config)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      const order = await pool.query<Order>('SELECT * FROM orders WHERE id = $1', [id]);
      if (order.rows.length === 0) {
        throw notFound('ORDER_NOT_FOUND', 'Order not found');
      }

      assertRelated(request.user!, order.rows[0]);

      reply.send(toOrderJson(order.rows[0]));
    }
  );

  // Update order status
  app.post(
    '/api/orders/:id/status',
    {
      schema: statusSchema,
      preHandler: [authenticate(config)],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as any;

      const rawStatus = body.status || body.to || body.new_status || body.state;
      if (!rawStatus) {
        throw badRequest('VALIDATION_ERROR', 'Missing status field');
      }

      const toStatus = normalizeStatus(rawStatus);

      const updated = await withTx(pool, async (db) => {
        // Lock order
        const o = await db.maybeOne<Order>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
        if (!o) {
          throw notFound('ORDER_NOT_FOUND', 'Order not found');
        }

        assertRelated(request.user!, o);

        // Check transition legality
        if (!canTransition(o.status as any, toStatus as any)) {
          throw conflict('ILLEGAL_TRANSITION', `Cannot move order from ${o.status} to ${toStatus}`, {
            from: o.status,
            to: toStatus,
          });
        }

        // Check role permission
        if (!isAllowedRole(o.status as any, toStatus as any, request.user!.role)) {
          throw conflict('FORBIDDEN', 'Your role cannot perform this transition');
        }

        // Special check: ACCEPTED requires payment
        if (toStatus === 'ACCEPTED' && o.payment_status !== 'PAID') {
          throw conflict('PAYMENT_REQUIRED', 'Order must be paid before it can be accepted');
        }

        // Apply transition
        const tsColumn = TS_COLUMN[toStatus as keyof typeof TS_COLUMN] || 'updated_at';
        const updated = await db.one<Order>(
          `UPDATE orders SET status = $2, ${tsColumn} = now(), updated_at = now()
           WHERE id = $1 AND status = $3 RETURNING *`,
          [id, toStatus, o.status]
        );

        await addEvent(db, id, 'STATUS_CHANGED', o.status, toStatus, request.user!);

        // Side effects
        if (toStatus === 'READY') {
          await markQueued(db, id);
        }

        if (toStatus === 'ACCEPTED') {
          // Calculate promised_at
          const prepTime = config.PREP_SLA_SEC;
          const travelEstimate = 300; // Basic estimate
          const promisedSec = prepTime + travelEstimate + 120;
          await db.none(
            `UPDATE orders SET promised_at = now() + make_interval(secs => $2) WHERE id = $1`,
            [id, promisedSec]
          );
        }

        if (toStatus === 'PICKED_UP') {
          await cancelPendingOffers(db, id);
        }

        if (toStatus === 'DELIVERED') {
          await releaseAssignedSlot(db, o);
        }

        if (toStatus === 'CANCELLED') {
          await cancelPendingOffers(db, id);
          await releaseAssignedSlot(db, o);
          await refundIfPaid(db, o);
        }

        return updated;
      });

      // Enqueue dispatch after commit
      if (toStatus === 'READY') {
        const { enqueueDispatchTick } = await import('../dispatch/queue.js');
        await enqueueDispatchTick(id);
      }

      reply.send(toOrderJson(updated));
    }
  );
}
