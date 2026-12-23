import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().default(8080),
  ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string(),
  JWT_SECRET: z.string(),
  JWT_TTL_SEC: z.coerce.number().default(86400),
  ADMIN_EMAIL: z.string().email().default('admin@tomato.test'),
  ADMIN_PASSWORD: z.string(),
  ENABLE_EVAL_ENDPOINTS: z.coerce.number().default(0),
  WEBHOOK_SECRET: z.string().default('whsec_aiopen_r2_test'),
  WEBHOOK_TOLERANCE_SEC: z.coerce.number().default(300),
  OFFER_TTL_SEC: z.coerce.number().default(30),
  RIDER_OFFLINE_AFTER_SEC: z.coerce.number().default(60),
  DISPATCH_RADIUS_STEPS_KM: z.string().default('3,5,8'),
  DISPATCH_RETRY_MS: z.coerce.number().default(2000),
  DISPATCH_GIVEUP_SEC: z.coerce.number().default(600),
  RIDER_DEFAULT_CAPACITY: z.coerce.number().default(2),
  WORKER_CONCURRENCY: z.coerce.number().default(8),
  PG_POOL_MAX: z.coerce.number().default(10),
  SSE_HEARTBEAT_SEC: z.coerce.number().default(15),
  ETA_SPEED_KMH: z.coerce.number().default(22),
  ETA_CIRCUITY: z.coerce.number().default(1.3),
  PREP_SLA_SEC: z.coerce.number().default(900),
  RATE_LIMIT_ENABLED: z.coerce.number().default(1),
  RATE_LIMIT_DEFAULT: z.coerce.number().default(1200),
  BATCHING_ENABLED: z.coerce.number().default(1),
  BATCH_MAX_PICKUP_DETOUR_M: z.coerce.number().default(1500),
  BATCH_MAX_DROP_SPREAD_M: z.coerce.number().default(3000),
  BATCH_MAX_ADDED_DELAY_SEC: z.coerce.number().default(420),
  RIDER_SPEED_MPS: z.coerce.number().default(6),
  SURGE_ENABLED: z.coerce.number().default(1),
  PRIORITY_WAIT_SEC: z.coerce.number().default(240),
  DISPATCH_RADIUS_MAX_KM: z.coerce.number().default(12),
  DISPATCH_TICK_MS: z.coerce.number().default(1000),
  UNPAID_TTL_SEC: z.coerce.number().default(900),
  REQUIRE_IDEMPOTENCY_KEY: z.coerce.number().default(0),
  PING_ARCHIVE: z.coerce.number().default(0),
  KEEPALIVE_ENABLED: z.coerce.number().default(1),
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  NODE_ENV: z.string().optional().default('development'),
  RENDER_EXTERNAL_URL: z.string().optional(),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(): Config {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid environment variables:', parsed.error.format());
    process.exit(1);
  }
  return parsed.data;
}

export const config = loadConfig();
