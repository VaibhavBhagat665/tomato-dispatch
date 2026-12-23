import { describe, it, expect } from 'vitest';
import { buildApp } from '../../src/app.js';
import { pool, redis, config } from '../setup.js';

describe('auth endpoints', () => {
  it('registers a new customer', async () => {
    const app = buildApp(config);
    app.decorate('pool', pool);
    app.decorate('redis', redis);
    app.decorate('config', config);

    const { authRoutes } = await import('../../src/modules/auth/routes.js');
    await app.register(authRoutes);

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `test_${Date.now()}@example.com`,
        password: 'test123',
        name: 'Test User',
        role: 'customer',
        lat: 12.97,
        lng: 77.59,
      },
    });

    expect(response.statusCode).toBe(201);
    const body = JSON.parse(response.body);
    expect(body.id).toBeDefined();
    expect(body.role).toBe('customer');
    expect(body.token).toBeDefined();

    await app.close();
  });

  it('logs in existing user', async () => {
    const app = buildApp(config);
    app.decorate('pool', pool);
    app.decorate('redis', redis);
    app.decorate('config', config);

    const { authRoutes } = await import('../../src/modules/auth/routes.js');
    await app.register(authRoutes);

    const email = `login_test_${Date.now()}@example.com`;

    // Register
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email,
        password: 'test123',
        name: 'Login Test',
        role: 'customer',
      },
    });

    // Login
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email,
        password: 'test123',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.token).toBeDefined();
    expect(body.user.email).toBe(email);

    await app.close();
  });
});
