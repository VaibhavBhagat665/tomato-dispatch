import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../../common/auth.js';
import type { PgPool } from '../../db/pool.js';

export async function adminRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;

  // Invariants check
  app.get(
    '/api/admin/invariants',
    { preHandler: [authenticate((app as any).config), requireRole('admin')] },
    async (request, reply) => {
      const checks: Array<{ name: string; violations: number; sample: any[] }> = [];

      // A. Orders with more than one live offer
      const a = await pool.query(
        `SELECT order_id FROM offers WHERE status IN ('PENDING', 'ACCEPTED')
         GROUP BY order_id HAVING count(*) > 1 LIMIT 5`
      );
      checks.push({
        name: 'orders_with_multiple_live_offers',
        violations: a.rowCount ?? 0,
        sample: a.rows,
      });

      // B. Assigned order with no accepted offer from that rider
      const b = await pool.query(
        `SELECT o.id FROM orders o WHERE o.rider_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.rider_id = o.rider_id AND f.status = 'ACCEPTED'
         ) LIMIT 5`
      );
      checks.push({
        name: 'assigned_order_without_accepted_offer',
        violations: b.rowCount ?? 0,
        sample: b.rows,
      });

      // C. Rider holding more than capacity
      const c = await pool.query(
        `SELECT r.id FROM riders r WHERE r.capacity <
           (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
          + (SELECT count(*) FROM offers f WHERE f.rider_id = r.id AND f.status = 'PENDING')
         LIMIT 5`
      );
      checks.push({
        name: 'rider_over_capacity',
        violations: c.rowCount ?? 0,
        sample: c.rows,
      });

      // D. Slot counter drift
      const d = await pool.query(
        `SELECT r.id FROM riders r WHERE r.slots_used <>
           (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
          + (SELECT count(*) FROM offers f WHERE f.rider_id = r.id AND f.status = 'PENDING')
         LIMIT 5`
      );
      checks.push({
        name: 'slot_counter_drift',
        violations: d.rowCount ?? 0,
        sample: d.rows,
      });

      // E. Duplicate idempotency keys
      const e = await pool.query(
        `SELECT customer_id, idempotency_key FROM orders WHERE idempotency_key IS NOT NULL
         GROUP BY customer_id, idempotency_key HAVING count(*) > 1 LIMIT 5`
      );
      checks.push({
        name: 'duplicate_idempotency_keys',
        violations: e.rowCount ?? 0,
        sample: e.rows,
      });

      const totalViolations = checks.reduce((sum, c) => sum + c.violations, 0);

      reply.send({
        ok: totalViolations === 0,
        checked_at: new Date().toISOString(),
        checks,
      });
    }
  );

  // Stuck orders
  app.get(
    '/api/admin/stuck-orders',
    { preHandler: [authenticate((app as any).config), requireRole('admin')] },
    async (request, reply) => {
      const stuck = await pool.query(
        `SELECT id, status, dispatch_state, created_at, ready_at, next_dispatch_at
         FROM orders
         WHERE status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP')
           AND dispatch_state = 'EXHAUSTED'
         ORDER BY created_at DESC LIMIT 50`
      );

      reply.send({ stuck: stuck.rows });
    }
  );
}
