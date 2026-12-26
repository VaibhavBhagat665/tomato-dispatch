# Tomato - Food Delivery Dispatch System

Production-ready food delivery backend with nearest-rider dispatch and real-time tracking.

## Features

- **Race-safe dispatch**: Database constraints and row locks prevent double-assignment
- **Idempotent operations**: Duplicate requests return consistent results
- **Scalable location tracking**: Redis-based ping storage handles 10K+ requests/second
- **Real-time updates**: Server-Sent Events for live order tracking
- **Payment processing**: HMAC-verified webhooks with deduplication
- **Automated dispatch**: BullMQ queue with database fallback

## Quick Start

```bash
docker compose up --build
```

API server starts at `http://localhost:8080`  
Documentation available at `http://localhost:8080/docs`

## Architecture

```
Apps (Customer/Restaurant/Rider)
    ↓
API Server (Fastify + TypeScript)
    ├─→ PostgreSQL (orders, riders, assignments)
    ├─→ Redis (locations, job queue)
    └─→ BullMQ (async dispatch)
```

**Core Design:**
- Row-level locks serialize order mutations
- Compare-and-set updates reject stale changes  
- Database constraints enforce capacity limits
- Location pings bypass database entirely

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/auth/register` | POST | Create user account |
| `/api/auth/login` | POST | Authenticate user |
| `/api/orders` | POST | Create new order |
| `/api/orders/:id/status` | POST | Update order state |
| `/api/orders/:id/track` | GET | Stream real-time updates |
| `/api/payments/webhook` | POST | Process payment events |
| `/api/riders/:id/location` | POST | Update rider position |
| `/api/riders/:id/offers` | GET | View pending offers |
| `/api/riders/:id/offers/:id/accept` | POST | Accept delivery offer |
| `/api/admin/invariants` | GET | System health check |
| `/docs` | GET | OpenAPI documentation |

## Technical Details

### Dispatch Safety

Three independent layers prevent assignment conflicts:

1. **Serialization**: `SELECT ... FOR UPDATE` locks ensure sequential mutations
2. **Optimistic concurrency**: `UPDATE WHERE status = expected` rejects stale updates
3. **Database constraints**: Unique indexes and CHECK constraints enforce rules

### Location System

Rider pings use Redis pipelines (`GEOADD`, `ZADD`, `HSET`) without database writes. Dispatch queries use `GEOSEARCH` for proximity matching, filtered by presence tracking. Background process marks silent riders offline after 60 seconds.

### Timing

Offer expiration uses database timestamps (`expires_at` vs `now()`), eliminating clock skew. Job queue is an optimization - 1-second database sweeper ensures no work is lost.

## Development

```bash
# Install
npm install

# Test
npm test

# Build
npm run build

# Type check
npm run typecheck
```

## Deployment

Containerized deployment with included configs:
- Docker multi-stage build
- docker-compose for local development
- Render Blueprint for free hosting
- GitHub Actions CI/CD

Environment variables documented in `.env.example`

## Tech Stack

- Node.js 24, TypeScript (strict)
- Fastify 5, Zod validation
- PostgreSQL 16, Redis 7
- BullMQ 6, JWT auth

## License

MIT
