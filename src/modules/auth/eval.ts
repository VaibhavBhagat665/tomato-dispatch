import { uuidv7 } from '../../common/ids.js';
import { signToken } from '../../common/auth.js';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';

interface EvalActorsRequest {
  riders?: number;
  restaurants?: number;
  customers?: number;
  near?: { lat: number; lng: number };
  rider_capacity?: number;
}

export async function createEvalActors(
  pool: PgPool,
  config: Config,
  body: EvalActorsRequest
): Promise<any> {
  const riderCount = Math.min(body.riders || 1, 500);
  const restaurantCount = Math.min(body.restaurants || 1, 500);
  const customerCount = Math.min(body.customers || 1, 500);
  const riderCapacity = body.rider_capacity || config.RIDER_DEFAULT_CAPACITY;

  const nearLat = body.near?.lat || 12.9716;
  const nearLng = body.near?.lng || 77.5946;

  // Customer home: 700m east
  const dLng = 700 / (111320 * Math.cos((nearLat * Math.PI) / 180));
  const customerLat = nearLat;
  const customerLng = nearLng + dLng;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const riders: any[] = [];
    const restaurants: any[] = [];
    const customers: any[] = [];

    // Create riders (upsert by email)
    for (let i = 0; i < riderCount; i++) {
      const email = `eval_rider_${i}@tomato.test`;
      const id = uuidv7();
      
      await client.query(
        `INSERT INTO users (id, role, name, email, password_hash)
         VALUES ($1, 'rider', $2, $3, NULL)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [id, `Rider ${i}`, email]
      );

      const userId = (
        await client.query('SELECT id FROM users WHERE email = $1', [email])
      ).rows[0].id;

      await client.query(
        `INSERT INTO riders (id, capacity) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET capacity = EXCLUDED.capacity`,
        [userId, riderCapacity]
      );

      const token = await signToken({ id: userId, role: 'rider', name: `Rider ${i}` }, config);
      riders.push({ id: userId, token, capacity: riderCapacity });
    }

    // Create restaurants (at exact near point)
    for (let i = 0; i < restaurantCount; i++) {
      const email = `eval_restaurant_${i}@tomato.test`;
      const id = uuidv7();

      await client.query(
        `INSERT INTO users (id, role, name, email, password_hash, home_lat, home_lng)
         VALUES ($1, 'restaurant', $2, $3, NULL, $4, $5)
         ON CONFLICT (email) DO UPDATE SET home_lat = EXCLUDED.home_lat, home_lng = EXCLUDED.home_lng`,
        [id, `Restaurant ${i}`, email, nearLat, nearLng]
      );

      const userId = (
        await client.query('SELECT id FROM users WHERE email = $1', [email])
      ).rows[0].id;

      const token = await signToken(
        { id: userId, role: 'restaurant', name: `Restaurant ${i}` },
        config
      );
      restaurants.push({ id: userId, token });
    }

    // Create customers (700m east)
    for (let i = 0; i < customerCount; i++) {
      const email = `eval_customer_${i}@tomato.test`;
      const id = uuidv7();

      await client.query(
        `INSERT INTO users (id, role, name, email, password_hash, home_lat, home_lng)
         VALUES ($1, 'customer', $2, $3, NULL, $4, $5)
         ON CONFLICT (email) DO UPDATE SET home_lat = EXCLUDED.home_lat, home_lng = EXCLUDED.home_lng`,
        [id, `Customer ${i}`, email, customerLat, customerLng]
      );

      const userId = (
        await client.query('SELECT id FROM users WHERE email = $1', [email])
      ).rows[0].id;

      const token = await signToken(
        { id: userId, role: 'customer', name: `Customer ${i}` },
        config
      );
      customers.push({ id: userId, token });
    }

    // Create admin
    const adminEmail = config.ADMIN_EMAIL;
    const adminId = uuidv7();
    
    await client.query(
      `INSERT INTO users (id, role, name, email, password_hash)
       VALUES ($1, 'admin', 'Admin', $2, NULL)
       ON CONFLICT (email) DO NOTHING`,
      [adminId, adminEmail]
    );

    const adminUser = (
      await client.query('SELECT id FROM users WHERE email = $1', [adminEmail])
    ).rows[0];

    const adminToken = await signToken(
      { id: adminUser.id, role: 'admin', name: 'Admin' },
      config
    );

    await client.query('COMMIT');

    return {
      riders,
      restaurants,
      customers,
      admin: { id: adminUser.id, token: adminToken },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
