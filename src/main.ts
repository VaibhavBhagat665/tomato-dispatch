import { config } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createRedis } from './redis/clients.js';
import { buildApp } from './app.js';

async function main() {
  const pool = createPool(config);
  const redis = createRedis(config);

  try {
    // Run migrations
    console.log('Running migrations...');
    await runMigrations(pool);
    console.log('✓ Migrations complete');

    // Build app
    const app = buildApp(config);

    // Attach dependencies
    app.decorate('pool', pool);
    app.decorate('redis', redis);
    app.decorate('config', config);

    // Register routes
    const { authRoutes } = await import('./modules/auth/routes.js');
    const { orderRoutes } = await import('./modules/orders/routes.js');
    const { paymentRoutes } = await import('./modules/payments/routes.js');
    const { riderRoutes } = await import('./modules/riders/routes.js');
    
    await app.register(authRoutes);
    await app.register(orderRoutes);
    await app.register(paymentRoutes);
    await app.register(riderRoutes);

    // Start server
    await app.listen({ port: config.PORT, host: '0.0.0.0' });

    console.log(`✓ Server listening on port ${config.PORT}`);
    console.log(`✓ OpenAPI docs at http://localhost:${config.PORT}/docs`);
    console.log(`✓ Role: ${config.ROLE}`);

    // Graceful shutdown
    const shutdown = async (signal: string) => {
      console.log(`\n${signal} received, shutting down gracefully...`);
      try {
        await app.close();
        await pool.end();
        redis.disconnect();
        console.log('✓ Shutdown complete');
        process.exit(0);
      } catch (err) {
        console.error('Error during shutdown:', err);
        process.exit(1);
      }
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (err) {
    console.error('Failed to start server:', err);
    await pool.end();
    redis.disconnect();
    process.exit(1);
  }
}

main();
