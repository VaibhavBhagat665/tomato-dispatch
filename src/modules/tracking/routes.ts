import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { notFound, forbidden, unauth } from '../../common/errors.js';
import { verifyToken } from '../../common/auth.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';

export async function trackingRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;
  const config = (app as any).config as Config;

  app.get('/api/orders/:id/track', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };

    // Auth: bearer token or query param
    const authHeader = request.headers.authorization;
    const accessToken = (request.query as any).access_token;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : accessToken;

    if (!token) {
      throw unauth('UNAUTHENTICATED', 'Missing access token');
    }

    const user = await verifyToken(token, config);

    // Check order exists and user has access
    const order = await pool.query(
      'SELECT * FROM orders WHERE id = $1',
      [id]
    );

    if (order.rows.length === 0) {
      throw notFound('ORDER_NOT_FOUND', 'Order not found');
    }

    const o = order.rows[0];
    
    // Check access
    const isAdmin = user.role === 'admin';
    const isCustomer = user.role === 'customer' && user.sub === o.customer_id;
    const isRestaurant = user.role === 'restaurant' && user.sub === o.restaurant_id;

    if (!isAdmin && !isCustomer && !isRestaurant) {
      throw forbidden('Not authorized to track this order');
    }

    // SSE setup
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    reply.raw.write('retry: 3000\n\n');

    // Send initial snapshot
    const snapshot = {
      type: 'snapshot',
      order_id: id,
      status: o.status,
      payment_status: o.payment_status,
      rider: null,
      phase: null,
      eta: 0,
      eta_minutes: 0,
      eta_seconds: 0,
      eta_at: null,
      distance_m: 0,
      is_late: false,
      seq: 1,
      ts: new Date().toISOString(),
    };

    reply.raw.write(`id: 1\ndata: ${JSON.stringify(snapshot)}\n\n`);

    // Heartbeat
    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(`: heartbeat\n\n`);
      } catch (err) {
        clearInterval(heartbeat);
      }
    }, config.SSE_HEARTBEAT_SEC * 1000);

    // Cleanup
    request.raw.on('close', () => {
      clearInterval(heartbeat);
      reply.raw.end();
    });

    // TODO: Subscribe to Redis pub/sub for real updates
    // For now, keep connection alive with heartbeats
  });
}
