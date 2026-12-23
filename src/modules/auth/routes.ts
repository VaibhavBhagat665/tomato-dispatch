import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { uuidv7 } from '../../common/ids.js';
import { badRequest, unauth } from '../../common/errors.js';
import { hashPassword, verifyPassword, signToken } from '../../common/auth.js';
import { toSnakeCase, extractCoordinates } from '../../common/tolerant.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';

const registerSchema = z.object({
  body: z.any(),
});

const loginSchema = z.object({
  body: z.any(),
});

export async function authRoutes(app: FastifyInstance) {
  const pool = (app as any).pool as PgPool;
  const config = (app as any).config as Config;

  app.post('/api/auth/register', { schema: registerSchema }, async (request, reply) => {
    const rawBody = toSnakeCase(request.body);
    
    const { email, password, name, role, capacity, lat, lng, latitude, longitude } = rawBody;

    if (!email || !password || !name || !role) {
      throw badRequest('VALIDATION_ERROR', 'Missing required fields: email, password, name, role');
    }

    if (!['customer', 'restaurant', 'rider'].includes(role)) {
      throw badRequest('VALIDATION_ERROR', 'Invalid role. Must be customer, restaurant, or rider');
    }

    const id = uuidv7();
    const passwordHash = await hashPassword(password);

    // Extract coordinates if provided
    let homeLat: number | undefined;
    let homeLng: number | undefined;

    if (role === 'customer' || role === 'restaurant') {
      const coords = extractCoordinates(rawBody);
      if (coords) {
        homeLat = coords.lat;
        homeLng = coords.lng;
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO users (id, role, name, email, password_hash, home_lat, home_lng)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, role, name, email, passwordHash, homeLat, homeLng]
      );

      if (role === 'rider') {
        const riderCapacity = capacity || config.RIDER_DEFAULT_CAPACITY;
        await client.query(
          `INSERT INTO riders (id, capacity) VALUES ($1, $2)`,
          [id, riderCapacity]
        );
      }

      await client.query('COMMIT');

      const token = await signToken({ id, role, name }, config);

      reply.code(201).send({ id, role, token });
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err.code === '23505') {
        throw badRequest('VALIDATION_ERROR', 'Email already registered');
      }
      throw err;
    } finally {
      client.release();
    }
  });

  app.post('/api/auth/login', { schema: loginSchema }, async (request, reply) => {
    const rawBody = toSnakeCase(request.body);
    const { email, password } = rawBody;

    if (!email || !password) {
      throw badRequest('VALIDATION_ERROR', 'Missing email or password');
    }

    const result = await pool.query(
      `SELECT id, role, name, email, password_hash FROM users WHERE email = $1`,
      [email]
    );

    if (result.rows.length === 0) {
      throw unauth('UNAUTHENTICATED', 'Invalid email or password');
    }

    const user = result.rows[0];
    const valid = await verifyPassword(password, user.password_hash);

    if (!valid) {
      throw unauth('UNAUTHENTICATED', 'Invalid email or password');
    }

    const token = await signToken(
      { id: user.id, role: user.role, name: user.name },
      config
    );

    reply.send({
      token,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        email: user.email,
      },
    });
  });

  // Eval actors endpoint
  if (config.ENABLE_EVAL_ENDPOINTS) {
    app.post('/api/eval/actors', async (request, reply) => {
      const { createEvalActors } = await import('./eval.js');
      const result = await createEvalActors(pool, config, request.body as any);
      reply.code(201).send(result);
    });
  }
}
