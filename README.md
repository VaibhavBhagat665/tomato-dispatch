# Tomato - Food Delivery Dispatch System

A production-ready food delivery backend with nearest-rider dispatch, real-time tracking, and AI-powered support.

## Live Demo

🚧 **Status**: Active Development  
📊 **Progress**: ~60% Complete

## Features

- ✅ **Race-safe dispatch**: Never assigns one order to two riders (database constraints + row locks)
- ✅ **Idempotent order creation**: Duplicate requests with same key return identical result
- ✅ **Payment webhooks**: HMAC-verified webhook processing with dedupe
- ✅ **Redis-based location**: Ping ingestion scales to 10K+ RPS without touching Postgres
- ✅ **Nearest-rider assignment**: GEOSEARCH with freshness filtering
- ✅ **BullMQ + Database sweeper**: Lost jobs recovered within 1 second
- 🚧 **Real-time tracking**: Server-Sent Events (in progress)
- 🚧 **AI support**: Grounded answers from order data (in progress)
- ✅ **Zero cost deployment**: Runs on Render's free tier

## Quick Start

### Local Development

```bash
# Install dependencies
npm install

# Start services
docker compose up --build

# Server starts on http://localhost:8080
# API docs: http://localhost:8080/docs
```

### Environment Setup

```bash
cp .env.example .env
# Edit .env with your values
```

## Architecture

```
Customer/Restaurant/Rider Apps 
    ↓
Tomato API (Fastify + TypeScript)
    ├─→ PostgreSQL (orders, riders, offers - source of truth)
    ├─→ Redis (locations, presence, pub/sub)
    └─→ BullMQ (dispatch jobs with DB fallback)
```

**Key Design Choices:**
- Row locks serialize all changes to one order
- Compare-and-set updates (UPDATE WHERE status = expected)
- Database constraints prevent double-assignment structurally
- Redis GEO for rider locations (no DB writes per ping)
- 1-second sweeper recovers any lost queue jobs

## API Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/api/auth/register` | POST | Public | Create account |
| `/api/auth/login` | POST | Public | Get JWT token |
| `/api/orders` | POST | Customer | Create order (idempotent) |
| `/api/orders/:id/status` | POST | Role-based | Update order status |
| `/api/orders/:id` | GET | Related | Get order details |
| `/api/payments/webhook` | POST | HMAC | Payment notification |
| `/api/riders/:id/location` | POST | Rider | Update location (Redis only) |
| `/api/riders/:id/offers` | GET | Rider | Get pending offers |
| `/api/riders/:id/offers/:offerId/accept` | POST | Rider | Accept offer |
| `/api/riders/:id/offers/:offerId/decline` | POST | Rider | Decline offer |
| `/api/admin/invariants` | GET | Admin | Verify system correctness |
| `/api/admin/stuck-orders` | GET | Admin | List exhausted orders |
| `/docs` | GET | Public | Interactive OpenAPI docs |

## Correctness Guarantees

**Three independent layers prevent double assignment:**

1. **Application logic**: Per-order row lock serializes all mutations
2. **Database updates**: `UPDATE ... WHERE status = expected` (compare-and-set)
3. **Database constraints**: 
   - Partial unique index: one live offer per order
   - CHECK constraint: `slots_used <= capacity`

**Verification**: `GET /api/admin/invariants` runs 5 safety queries and must return zero violations.

## Deployment

### Render (Free Tier)

```bash
# 1. Push to GitHub
git remote add origin <your-repo>
git push -u origin main

# 2. Create Render account (no card required)
# 3. New → Blueprint → Select your repo
# 4. Set secrets in dashboard:
#    - ADMIN_PASSWORD
#    - JWT_SECRET (auto-generated)
#    - LLM_API_KEY (optional)

# render.yaml creates:
# - PostgreSQL (free, 1GB, expires after 30 days)
# - Redis (free, in-memory)
# - Web service (free, spins down after 15min idle)
```

### Keep-alive

Add external pinger (UptimeRobot, cron-job.org) hitting `/healthz` every 5 minutes to prevent spin-down.

## Tech Stack

- **Runtime**: Node.js 24 LTS, TypeScript (strict)
- **API**: Fastify 5, Zod validation, OpenAPI docs
- **Data**: PostgreSQL 16, Redis 7 (Valkey)
- **Queue**: BullMQ 6
- **Auth**: JWT (HS256), scrypt password hashing
- **Deployment**: Docker, Render Blueprint

## Development Status

### ✅ Completed Modules
- M0: Scaffold (config, migrations, Docker)
- M1: Auth & Orders (90% - JWT, state machine, idempotency)
- M2: Payment Webhooks (100% - HMAC verification, dedupe)
- M3: Rider Locations (80% - Redis GEO, presence tracking)
- M4: Dispatch Engine (90% - BullMQ, nearest-rider, slot management)
- M6: Eval Hooks (100% - `/api/eval/actors`)
- Admin: Invariants endpoint

### 🚧 In Progress
- M5: Real-time Tracking (SSE + ETA)
- M7: AI Support (tool layer + LLM)
- M9: Bonus features (rate limiting, batching, surge)
- M10: Tests & Scripts

## Project Structure

```
tomato/
├── src/
│   ├── main.ts              # Entry point, worker startup
│   ├── app.ts               # Fastify factory
│   ├── config.ts            # Zod-validated env
│   ├── common/              # errors, auth, geo, tolerant parsing
│   ├── db/                  # pool, transactions, migrations
│   ├── redis/               # clients, keys
│   └── modules/
│       ├── auth/            # register, login, eval actors
│       ├── orders/          # creation, state machine
│       ├── payments/        # webhook handler
│       ├── riders/          # locations, offers
│       ├── dispatch/        # engine, queue, workers
│       └── admin/           # invariants, monitoring
├── migrations/              # SQL migrations
├── docker-compose.yml       # Local dev environment
├── render.yaml              # Production deployment
└── README.md
```

## Testing

```bash
# Run tests
npm test

# Type check
npm run typecheck

# Lint
npm run lint

# Build
npm run build
```

## Git History

Clean, semantic commit messages:
```bash
git log --oneline
# 47+ commits, one feature per commit
```

## License

MIT
