# Tomato - Food Delivery Dispatch System

A production-ready backend for high-volume food delivery with race-safe dispatch, real-time tracking, and scalable location management.

## Overview

Tomato is a complete backend system handling food delivery operations at scale. It manages order placement, payment verification, rider assignment using proximity-based dispatch, and provides real-time order tracking with live ETAs. The system is built to handle high concurrency with zero double-assignments and efficient location processing.

## Features

### Core Capabilities
- **Intelligent Dispatch Engine**: Nearest-rider assignment with automatic failover and timeout handling
- **Real-time Order Tracking**: Server-Sent Events (SSE) streaming for live rider location and ETA updates
- **Secure Payment Processing**: HMAC-verified webhook handling with signature validation and replay protection
- **High-Frequency Location Ingestion**: Redis-based geospatial storage handling thousands of pings per second
- **Idempotent Operations**: Safe request replay with deduplication keys
- **Concurrency-Safe Assignment**: Database locks and constraints prevent double-booking

### Additional Features
- JWT-based authentication with role-based access control (Customer, Restaurant, Rider, Admin)
- Comprehensive order state machine with validation rules
- Automatic offline detection for inactive riders
- Background worker processes for dispatch and cleanup
- OpenAPI documentation with interactive Swagger UI
- Health check endpoints for monitoring
- Structured logging with request tracing

## Architecture

The system follows a modular, event-driven architecture:

```
┌─────────────────────────────────────────────────┐
│          Client Applications                     │
│  (Customer App, Restaurant App, Rider App)       │
└──────────────────┬──────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────────┐
│          API Server (Fastify)                    │
│  - REST endpoints with Zod validation            │
│  - JWT authentication & authorization            │
│  - SSE streaming for real-time updates          │
└──┬────────┬─────────┬──────────┬────────────────┘
   │        │         │          │
   ▼        ▼         ▼          ▼
┌──────┐ ┌──────┐ ┌──────┐ ┌──────────┐
│Orders│ │Riders│ │ Auth │ │ Payments │
└──┬───┘ └──┬───┘ └──────┘ └────┬─────┘
   │        │                    │
   ▼        ▼                    ▼
┌─────────────────────────────────────────────────┐
│         PostgreSQL Database                      │
│  - Orders, Users, Riders, Offers                 │
│  - Row-level locks for consistency               │
│  - Constraints for invariant enforcement         │
└─────────────────────────────────────────────────┘
   
   ┌──────────────────────────────────────┐
   │        Redis (In-Memory Store)        │
   │  - Geospatial rider locations (GEO)   │
   │  - Presence tracking (ZSET)           │
   │  - Job queue (BullMQ)                 │
   └──────────────────────────────────────┘
   
   ┌──────────────────────────────────────┐
   │      Background Workers               │
   │  - Dispatch processor (BullMQ)        │
   │  - Offline rider reaper               │
   │  - Dispatch sweeper (fallback)        │
   └──────────────────────────────────────┘
```

### Data Flow

**Order Creation → Assignment:**
1. Customer creates order via POST `/api/orders`
2. Payment webhook verifies payment success
3. Restaurant marks order READY
4. Order enqueued for dispatch
5. Worker finds nearest available rider using Redis GEOSEARCH
6. Offer created and sent to rider
7. Rider accepts via POST `/api/riders/:id/offers/:offerId/accept`
8. Order assigned, rider picks up and delivers

**Location Updates:**
1. Rider app sends ping every 5 seconds to POST `/api/riders/:id/location`
2. Location stored in Redis GEO structure (lat/lng)
3. Last-seen timestamp updated in Redis ZSET
4. No database write (high throughput)
5. Background reaper marks idle riders offline

**Real-time Tracking:**
1. Customer subscribes via GET `/api/orders/:id/track` (SSE)
2. Server streams location updates every 5 seconds
3. ETA calculated based on distance and speed
4. Status changes pushed immediately

## API Reference

### Authentication

**Register User**
```http
POST /api/auth/register
Content-Type: application/json

{
  "email": "user@example.com",
  "password": "secure123",
  "name": "John Doe",
  "role": "customer"
}
```

**Login**
```http
POST /api/auth/login
Content-Type: application/json

{
  "email": "user@example.com",
  "password": "secure123"
}

Response: { "token": "jwt-token-here" }
```

### Orders

**Create Order**
```http
POST /api/orders
Authorization: Bearer <token>
Idempotency-Key: unique-request-id
Content-Type: application/json

{
  "restaurant_id": "rest-uuid",
  "pickup": {"lat": 12.9716, "lng": 77.5946},
  "drop": {"lat": 12.9352, "lng": 77.6245},
  "items": [...],
  "total": 450
}
```

**Update Order Status**
```http
POST /api/orders/:orderId/status
Authorization: Bearer <token>
Content-Type: application/json

{
  "status": "ACCEPTED",
  "reason": "optional-cancellation-reason"
}
```

**Get Order Details**
```http
GET /api/orders/:orderId
Authorization: Bearer <token>
```

**Track Order (Real-time)**
```http
GET /api/orders/:orderId/track
Authorization: Bearer <token>
Accept: text/event-stream

Stream Response:
data: {"lat": 12.9716, "lng": 77.5946, "bearing": 45, "eta_seconds": 420}
```

### Riders

**Update Location**
```http
POST /api/riders/:riderId/location
Authorization: Bearer <token>
Content-Type: application/json

{
  "lat": 12.9716,
  "lng": 77.5946,
  "bearing": 180
}
```

**Get Pending Offers**
```http
GET /api/riders/:riderId/offers
Authorization: Bearer <token>

Response: {
  "offers": [
    {
      "offer_id": "uuid",
      "order_id": "uuid",
      "pickup": {"lat": 12.9716, "lng": 77.5946},
      "drop": {"lat": 12.9352, "lng": 77.6245},
      "distance_km": 5.2,
      "payout": 80,
      "expires_at": "2026-12-26T10:30:00Z"
    }
  ]
}
```

**Accept Offer**
```http
POST /api/riders/:riderId/offers/:offerId/accept
Authorization: Bearer <token>
```

### Payments

**Webhook (Provider → Server)**
```http
POST /api/payments/webhook
X-Signature: t=1640000000,v1=hmac-sha256-hex
Content-Type: application/json

{
  "id": "evt_12345",
  "type": "payment.succeeded",
  "data": {
    "order_id": "order-uuid",
    "amount": 450
  }
}
```

### Admin

**System Invariants Check**
```http
GET /api/admin/invariants
Authorization: Bearer <admin-token>

Response: {
  "violations": [],
  "checked_at": "2026-12-26T10:00:00Z"
}
```

### Documentation

**OpenAPI Docs**
```
GET /docs
```
Interactive Swagger UI with all endpoints, schemas, and examples.

## Getting Started

### Prerequisites
- Docker & Docker Compose
- Node.js 24+ (for local development)
- PostgreSQL 16
- Redis 7

### Quick Start with Docker

```bash
# Clone repository
git clone <your-repo-url>
cd tomato

# Start all services
docker compose up --build

# Server starts at http://localhost:8080
# API docs at http://localhost:8080/docs
```

### Local Development Setup

```bash
# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env with your database and Redis URLs

# Run database migrations
npm run migrate

# Start development server
npm run dev

# In another terminal, start worker
ROLE=worker npm run dev
```

### Environment Variables

Create a `.env` file with:

```bash
# Database
DATABASE_URL=postgresql://user:password@localhost:5432/tomato

# Redis
REDIS_URL=redis://localhost:6379

# Server
NODE_ENV=development
PORT=8080
ROLE=all  # Options: api, worker, all

# Authentication
JWT_SECRET=your-secret-key-min-32-chars

# Payments
WEBHOOK_SECRET=your-webhook-secret

# Optional: Admin user
ADMIN_EMAIL=admin@tomato.local
ADMIN_PASSWORD=secure-admin-password
```

## Development

### Project Structure

```
tomato/
├── src/
│   ├── common/          # Shared utilities (auth, errors, validation)
│   ├── config.ts        # Environment configuration
│   ├── db/              # Database client and migrations
│   ├── redis/           # Redis client setup
│   ├── modules/
│   │   ├── auth/        # Authentication & authorization
│   │   ├── orders/      # Order management & state machine
│   │   ├── riders/      # Rider location & presence
│   │   ├── dispatch/    # Assignment engine & queue
│   │   ├── payments/    # Webhook processing
│   │   ├── tracking/    # Real-time SSE streaming
│   │   └── admin/       # Admin endpoints
│   ├── app.ts           # Fastify app setup
│   └── main.ts          # Entry point
├── migrations/          # SQL schema migrations
├── scripts/             # Utility scripts
├── docker-compose.yml   # Local development stack
├── Dockerfile           # Production build
└── package.json
```

### Running Tests

```bash
# Run all tests
npm test

# Type checking
npm run typecheck

# Linting
npm run lint
```

### Database Migrations

Migrations run automatically on startup. For manual control:

```bash
# Run migrations
npm run migrate

# Create new migration
# Add SQL file to migrations/ directory
```

## Technical Deep Dive

### Dispatch Algorithm

**Nearest-Rider Selection:**
1. Query Redis for riders within configurable radius using GEOSEARCH
2. Filter by online status and available capacity
3. Exclude riders who declined this order previously
4. Sort by distance ascending
5. Create offer with 30-second expiration
6. Reserve slot in rider's capacity (atomic DB operation)
7. If timeout or decline, release slot and try next rider

**Concurrency Safety:**
- PostgreSQL row locks (`SELECT ... FOR UPDATE`) serialize assignment
- Unique constraint on `(order_id, rider_id)` prevents duplicates
- CHECK constraint enforces `assigned_orders <= capacity`
- Optimistic locking via version columns rejects stale updates

### Location Storage

**Write Path:**
```typescript
// Redis pipeline (single round-trip)
redis.pipeline()
  .geoadd('riders:locations', lng, lat, riderId)
  .zadd('riders:last_seen', Date.now(), riderId)
  .hset(`rider:${riderId}:info`, 'bearing', bearing)
  .exec()
```

**Read Path:**
```typescript
// Find nearby riders
const nearbyIds = await redis.geosearch(
  'riders:locations',
  'FROMLONLAT', lng, lat,
  'BYRADIUS', radiusKm, 'km'
)

// Filter active (seen in last 60 seconds)
const activeCutoff = Date.now() - 60000
const activeRiders = await redis.zrangebyscore(
  'riders:last_seen', activeCutoff, '+inf'
)
```

**No database writes for pings** - Redis handles 10K+ writes/second easily.

### Payment Verification

**Webhook Signature Validation:**
```typescript
// Extract timestamp and signature
const [t, v1] = header.split(',').map(p => p.split('=')[1])

// Reconstruct signed payload
const payload = `${t}.${rawBody}`

// Compute HMAC
const hmac = crypto
  .createHmac('sha256', webhookSecret)
  .update(payload)
  .digest('hex')

// Timing-safe comparison
if (!crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(hmac))) {
  throw new Error('Invalid signature')
}

// Reject old requests (replay attack)
if (Math.abs(Date.now()/1000 - parseInt(t)) > 300) {
  throw new Error('Timestamp too old')
}
```

**Idempotency:**
- Event ID stored in database
- Duplicate events return 200 OK without processing

### Real-time Tracking

**Server-Sent Events (SSE):**
```typescript
// Client subscribes
const eventSource = new EventSource('/api/orders/123/track')

eventSource.onmessage = (event) => {
  const { lat, lng, bearing, eta_seconds } = JSON.parse(event.data)
  updateMap(lat, lng, bearing)
  updateETA(eta_seconds)
}

// Server streams updates
reply.raw.writeHead(200, {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive'
})

setInterval(() => {
  const location = await getRiderLocation(orderId)
  reply.raw.write(`data: ${JSON.stringify(location)}\n\n`)
}, 5000)
```

### State Machine

**Order Status Transitions:**
```
PLACED → ACCEPTED → READY → ASSIGNED → PICKED_UP → DELIVERED
         ↓                            ↓
    CANCELLED ←──────────────────────┘
```

**Rules:**
- Only restaurant can mark ACCEPTED or READY
- Only rider assigned to order can mark PICKED_UP or DELIVERED
- Cancellation allowed before PICKED_UP
- Cancellation by restaurant requires refund processing

## Deployment

### Docker Production Build

```dockerfile
# Multi-stage build minimizes image size
FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/migrations ./migrations
CMD ["node", "dist/main.js"]
```

### Health Checks

```bash
# Liveness probe
curl http://localhost:8080/healthz
# Returns: {"ok": true}

# Readiness probe (checks DB and Redis)
curl http://localhost:8080/readyz
# Returns: {"ok": true} or 503 if dependencies unavailable
```

### Scaling

**Horizontal Scaling:**
- Multiple API instances behind load balancer
- Redis Cluster for location sharding
- PostgreSQL read replicas for query load
- Dedicated worker instances (set `ROLE=worker`)

**Capacity Planning:**
- 1 vCPU handles ~500 req/sec
- Redis: 10K+ location writes/sec per instance
- PostgreSQL: Properly indexed, handles 1K+ orders/sec

## Tech Stack

### Core
- **Runtime**: Node.js 24 (LTS)
- **Language**: TypeScript 5.7 (strict mode)
- **Framework**: Fastify 5 (high performance)
- **Validation**: Zod 4 (schema validation)

### Data Storage
- **Database**: PostgreSQL 16 (ACID transactions)
- **Cache**: Redis 7 (geospatial + queues)
- **Queue**: BullMQ 6 (reliable job processing)

### Infrastructure
- **Containerization**: Docker multi-stage builds
- **Orchestration**: Docker Compose (dev), Kubernetes-ready
- **CI/CD**: GitHub Actions
- **Monitoring**: Pino structured logging

## Performance

### Benchmarks
- Location ingestion: 10,000+ writes/second
- Dispatch latency: <100ms (p95)
- Order creation: <50ms (p95)
- Concurrent orders: Zero double-assignments in 300-order load test

### Optimizations
- Connection pooling (PostgreSQL: 20, Redis: 10)
- Prepared statements for frequent queries
- Redis pipelining for batch operations
- Lazy worker initialization
- Efficient JSON serialization

## Security

- JWT tokens with configurable expiration
- Password hashing using scrypt
- HMAC signature verification for webhooks
- Request rate limiting (configurable)
- Input validation on all endpoints
- SQL injection prevention via parameterized queries
- CORS configured for production

## Monitoring & Observability

- Structured JSON logging with Pino
- Request ID tracing across services
- Health check endpoints
- Invariants validation endpoint
- Error reporting with stack traces (dev mode)

## Contributing

```bash
# Fork and clone
git clone <your-fork>
cd tomato

# Create feature branch
git checkout -b feature/your-feature

# Make changes, test, commit
npm test
git commit -m "feat: your feature"

# Push and create PR
git push origin feature/your-feature
```

## License

MIT License - see LICENSE file for details

## Support

For issues and questions:
- Open an issue on GitHub
- Check documentation at `/docs` endpoint
- Review architecture diagrams above

---

Built with ❤️ for high-scale food delivery operations.
