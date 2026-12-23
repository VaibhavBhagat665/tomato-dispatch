import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../../common/auth.js';
import { forbidden, badRequest } from '../../common/errors.js';
import { toSnakeCase, extractCoordinates } from '../../common/tolerant.js';
import { redisKeys } from '../../redis/keys.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';
import type Redis from 'ioredis';

export async function riderRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;
  const redis = (app as any).redis as Redis;
  const config = (app as any).config as Config;

  // Post location
  app.post(
    '/api/riders/:id/location',
    { preHandler: [authenticate(config), requireRole('rider')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      if (request.user!.id !== id) {
        throw forbidden('Can only update your own location');
      }

      const body = toSnakeCase(request.body);
      const coords = extractCoordinates(body);

      if (!coords) {
        throw badRequest('VALIDATION_ERROR', 'Missing or invalid coordinates');
      }

      const { lat, lng } = coords;
      const heading = body.heading;
      const speed = body.speed;
      const nowMs = Date.now();

      // Pipeline: add to geo, update last-seen, store details
      const pipeline = redis.pipeline();
      pipeline.geoadd(redisKeys.geoRiders, lng, lat, id);
      pipeline.zadd(redisKeys.seenRiders, nowMs, id);
      pipeline.hset(redisKeys.riderLoc(id), { lat, lng, heading, speed, ts: nowMs });
      pipeline.pexpire(redisKeys.riderLoc(id), 180_000);

      const results = await pipeline.exec();
      const cameOnline = results![1][1] === 1;

      // If came online, update status in database
      if (cameOnline) {
        await pool.query(
          `UPDATE riders SET status = 'ONLINE', last_seen_at = now() WHERE id = $1`,
          [id]
        );
        // TODO: nudge dispatcher for waiting orders
      }

      reply.send({ ok: true, status: 'ONLINE' });
    }
  );

  // Get rider info
  app.get(
    '/api/riders/:id',
    { preHandler: [authenticate(config)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      if (request.user!.role !== 'admin' && request.user!.id !== id) {
        throw forbidden('Cannot view other riders');
      }

      const rider = await pool.query(
        `SELECT r.*, u.name, u.email FROM riders r
         JOIN users u ON r.id = u.id WHERE r.id = $1`,
        [id]
      );

      if (rider.rows.length === 0) {
        throw badRequest('VALIDATION_ERROR', 'Rider not found');
      }

      const r = rider.rows[0];

      // Check online status from Redis
      const score = await redis.zscore(redisKeys.seenRiders, id);
      const isOnline = score ? (Date.now() - parseInt(score)) < (config.RIDER_OFFLINE_AFTER_SEC * 1000) : false;

      // Get location
      const loc = await redis.hgetall(redisKeys.riderLoc(id));

      reply.send({
        id: r.id,
        name: r.name,
        status: isOnline ? 'ONLINE' : 'OFFLINE',
        online: isOnline,
        last_seen_at: score ? new Date(parseInt(score)).toISOString() : r.last_seen_at?.toISOString(),
        lat: loc.lat ? parseFloat(loc.lat) : null,
        lng: loc.lng ? parseFloat(loc.lng) : null,
        capacity: r.capacity,
        slots_used: r.slots_used,
        busy: r.slots_used > 0,
      });
    }
  );

  // Get offers for rider
  app.get(
    '/api/riders/:id/offers',
    { preHandler: [authenticate(config)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      if (request.user!.role !== 'admin' && request.user!.id !== id) {
        throw forbidden('Cannot view other riders offers');
      }

      const offers = await pool.query(
        `SELECT o.*, ord.pickup_lat, ord.pickup_lng, ord.drop_lat, ord.drop_lng
         FROM offers o
         JOIN orders ord ON o.order_id = ord.id
         WHERE o.rider_id = $1 AND o.status = 'PENDING'
         ORDER BY o.created_at`,
        [id]
      );

      const riderLoc = await redis.hgetall(redisKeys.riderLoc(id));
      const riderLat = riderLoc.lat ? parseFloat(riderLoc.lat) : null;
      const riderLng = riderLoc.lng ? parseFloat(riderLoc.lng) : null;

      const result = offers.rows.map((o) => {
        const now = new Date();
        const expiresAt = new Date(o.expires_at);
        const ttlSeconds = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));

        // Calculate distance to pickup if rider location available
        let distanceToPickup = o.distance_m;
        if (riderLat && riderLng) {
          const toRad = (deg: number) => (deg * Math.PI) / 180;
          const R = 6371e3;
          const φ1 = toRad(riderLat);
          const φ2 = toRad(o.pickup_lat);
          const Δφ = toRad(o.pickup_lat - riderLat);
          const Δλ = toRad(o.pickup_lng - riderLng);
          const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
                    Math.cos(φ1) * Math.cos(φ2) *
                    Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          distanceToPickup = Math.round(R * c);
        }

        return {
          offer_id: o.id,
          order_id: o.order_id,
          expires_at: expiresAt.toISOString(),
          ttl_seconds: ttlSeconds,
          pickup: { lat: o.pickup_lat, lng: o.pickup_lng },
          dropoff: { lat: o.drop_lat, lng: o.drop_lng },
          distance_to_pickup_m: distanceToPickup,
        };
      });

      reply.send({ offers: result });
    }
  );

  // Accept offer
  app.post(
    '/api/riders/:id/offers/:offerId/accept',
    { preHandler: [authenticate(config), requireRole('rider')] },
    async (request, reply) => {
      const { id, offerId } = request.params as { id: string; offerId: string };

      if (request.user!.id !== id) {
        throw forbidden('Can only accept your own offers');
      }

      const { acceptOffer } = await import('../dispatch/offers.js');
      const result = await acceptOffer(pool, id, offerId, request.user!);

      reply.send(result);
    }
  );

  // Decline offer
  app.post(
    '/api/riders/:id/offers/:offerId/decline',
    { preHandler: [authenticate(config), requireRole('rider')] },
    async (request, reply) => {
      const { id, offerId } = request.params as { id: string; offerId: string };

      if (request.user!.id !== id) {
        throw forbidden('Can only decline your own offers');
      }

      const { declineOffer } = await import('../dispatch/offers.js');
      await declineOffer(pool, id, offerId, request.user!);

      reply.send({ offer_id: offerId, status: 'DECLINED' });
    }
  );
}
