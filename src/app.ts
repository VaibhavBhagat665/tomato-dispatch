import Fastify from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { AppError } from './common/errors.js';
import type { Config } from './config.js';

export function buildApp(config: Config) {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'production' ? 'info' : 'debug',
    },
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
    trustProxy: true,
    keepAliveTimeout: 65000,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // CORS
  app.register(cors, { origin: true, credentials: true });

  // Swagger
  app.register(swagger, {
    openapi: {
      info: {
        title: 'Tomato API',
        description: 'Food delivery dispatch system',
        version: '1.0.0',
      },
      servers: [{ url: 'http://localhost:8080' }],
    },
  });

  app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: false,
    },
  });

  // Health checks
  app.get('/healthz', async () => ({ ok: true }));

  app.get('/readyz', async (request, reply) => {
    try {
      const pool = (request.server as any).pool;
      const redis = (request.server as any).redis;
      if (!pool || !redis) {
        reply.code(503);
        return { ok: false, error: 'Dependencies not ready' };
      }
      await pool.query('SELECT 1');
      await redis.ping();
      return { ok: true };
    } catch (err) {
      reply.code(503);
      return { ok: false, error: 'Health check failed' };
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = request.id;

    if (error instanceof AppError) {
      reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
        request_id: requestId,
      });
      return;
    }

    // Validation errors from Zod
    if (error && typeof error === 'object' && 'validation' in error) {
      reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          details: (error as any).validation,
        },
        request_id: requestId,
      });
      return;
    }

    // Log unexpected errors for debugging
    request.log.error(error);

    reply.code(500).send({
      error: {
        code: 'INTERNAL',
        message: config.NODE_ENV === 'production' ? 'Internal server error' : (error as any)?.message || 'Unknown error',
      },
      request_id: requestId,
    });
  });

  // 404 handler
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
      },
      request_id: request.id,
    });
  });

  // Register routes (will be added by main.ts)
  app.register(async (instance) => {
    // Routes placeholder - will be imported and registered
  }, { prefix: '' });

  return app;
}
