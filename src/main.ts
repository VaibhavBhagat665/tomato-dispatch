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

    // Bootstrap admin user
    if (config.ADMIN_PASSWORD) {
      const { hashPassword } = await import('./common/auth.js');
      const { uuidv7 } = await import('./common/ids.js');
      const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
      const adminId = uuidv7();
      
      await pool.query(
        `INSERT INTO users (id, role, name, email, password_hash)
         VALUES ($1, 'admin', 'Admin', $2, $3)
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [adminId, config.ADMIN_EMAIL, passwordHash]
      );
      console.log('✓ Admin user ready');
    }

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
    const { adminRoutes } = await import('./modules/admin/routes.js');
    const { trackingRoutes } = await import('./modules/tracking/routes.js');
    
    await app.register(authRoutes);
    await app.register(orderRoutes);
    await app.register(paymentRoutes);
    await app.register(riderRoutes);
    await app.register(adminRoutes);
    await app.register(trackingRoutes);

    // Start dispatch worker if ROLE includes worker
    let dispatchWorker: any = null;
    let sweeperInterval: NodeJS.Timeout | null = null;
    let reaperInterval: NodeJS.Timeout | null = null;
    
    if (config.ROLE === 'all' || config.ROLE === 'worker') {
      const { createDispatchQueue, startDispatchWorker, enqueueDispatchTick } = await import('./modules/dispatch/queue.js');
      const { createDispatchProcessor } = await import('./modules/dispatch/worker.js');
      const { startDispatchSweeper } = await import('./modules/dispatch/worker.js');
      const { startOfflineReaper } = await import('./modules/riders/reaper.js');

      createDispatchQueue(redis, config);
      const processor = createDispatchProcessor(pool, redis, config);
      dispatchWorker = await startDispatchWorker(redis, config, processor);
      sweeperInterval = await startDispatchSweeper(pool, redis, config, enqueueDispatchTick);
      reaperInterval = await startOfflineReaper(pool, redis, config);
      
      console.log('✓ Dispatch worker started');
      console.log('✓ Offline reaper started');
    }

    // Start server
    await app.listen({ port: config.PORT, host: '0.0.0.0' });

    console.log(`✓ Server listening on port ${config.PORT}`);
    console.log(`✓ OpenAPI docs at http://localhost:${config.PORT}/docs`);
    console.log(`✓ Role: ${config.ROLE}`);

    // Graceful shutdown
    const shutdown = async (signal: string) => {
      console.log(`\n${signal} received, shutting down gracefully...`);
      try {
        if (sweeperInterval) clearInterval(sweeperInterval);
        if (reaperInterval) clearInterval(reaperInterval);
        if (dispatchWorker) await dispatchWorker.close();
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
