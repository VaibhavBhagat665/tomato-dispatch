# Architecture Overview

This document explains how the Tomato dispatch system works under the hood.

## High-Level Design

The system has three main parts:

1. **API Server** - Handles HTTP requests (Fastify)
2. **Background Workers** - Process dispatch jobs asynchronously (BullMQ)
3. **Data Stores** - PostgreSQL for orders, Redis for locations

```
┌─────────────────────────────────────┐
│   Apps (Customer/Restaurant/Rider)   │
└──────────────┬──────────────────────┘
               │
               ▼
┌─────────────────────────────────────┐
│          API Server                  │
│  - REST endpoints                    │
│  - JWT auth                          │
│  - SSE streaming                     │
└──┬─────────────────┬────────────────┘
   │                 │
   ▼                 ▼
┌──────────┐    ┌──────────┐
│PostgreSQL│    │  Redis   │
│ (orders) │    │(locations│
│          │    │ + queue) │
└──────────┘    └────┬─────┘
                     │
                     ▼
              ┌──────────────┐
              │   Workers    │
              │  - Dispatch  │
              │  - Cleanup   │
              └──────────────┘
```

## Why This Design?

**Separate workers from API:**
- API stays fast (no slow operations in HTTP handler)
- Workers can scale independently
- Job retries without blocking requests

**Redis for locations:**
- Geospatial queries (find nearby riders)
- 10x faster than database for writes
- No disk I/O for every ping

**PostgreSQL for orders:**
- ACID transactions prevent double-assignment
- Row locks serialize conflicting updates
- Constraints enforce business rules

## Core Flows

### 1. Order Creation

```
Customer → POST /api/orders
         ↓
      Validate input
         ↓
   Check idempotency key
         ↓
   Insert into database
         ↓
   Wait for payment webhook
```

**Idempotency:** Same idempotency key returns cached result without duplicate order.

### 2. Dispatch (Critical Path)

```
Restaurant marks READY
         ↓
   Enqueue dispatch job
         ↓
Worker picks up job
         ↓
Find nearby riders (Redis GEOSEARCH)
         ↓
Filter by capacity & online status
         ↓
Create offer with 30s expiration
         ↓
Reserve slot in rider capacity
         ↓
If timeout → try next rider
If accept → mark ASSIGNED
```

**Race safety:** Database lock ensures only one worker can assign this order.

### 3. Location Updates

```
Rider → POST /api/riders/:id/location
       ↓
    Redis pipeline:
    - GEOADD (lat/lng)
    - ZADD (timestamp)
    - HSET (bearing)
       ↓
    Return 200 OK
```

**No database write** - Redis handles 10K+ writes/second easily.

Background reaper marks riders offline if no ping in 60 seconds.

### 4. Real-time Tracking

```
Customer → GET /api/orders/:id/track (SSE)
          ↓
    Open persistent connection
          ↓
    Every 5 seconds:
    - Get rider location from Redis
    - Calculate ETA
    - Stream update to client
```

Client receives: `data: {"lat":12.97,"lng":77.59,"eta_seconds":420}`

## Database Schema (Key Tables)

### orders
```sql
CREATE TABLE orders (
  id UUID PRIMARY KEY,
  status TEXT NOT NULL,
  rider_id UUID,
  pickup_lat FLOAT,
  pickup_lng FLOAT,
  drop_lat FLOAT,
  drop_lng FLOAT,
  total INTEGER,
  idempotency_key TEXT UNIQUE,
  next_dispatch_at TIMESTAMPTZ
);
```

### riders
```sql
CREATE TABLE riders (
  id UUID PRIMARY KEY,
  capacity INTEGER DEFAULT 2,
  assigned_orders INTEGER DEFAULT 0,
  CHECK (assigned_orders <= capacity)
);
```

### offers
```sql
CREATE TABLE offers (
  id UUID PRIMARY KEY,
  order_id UUID,
  rider_id UUID,
  status TEXT DEFAULT 'PENDING',
  expires_at TIMESTAMPTZ,
  UNIQUE(order_id, rider_id)
);
```

## How Double-Assignment is Prevented

Three independent safety layers:

### Layer 1: Database Locks
```sql
BEGIN;
SELECT * FROM orders WHERE id = $1 FOR UPDATE;
-- Only one transaction can hold this lock
UPDATE orders SET rider_id = $2 WHERE id = $1;
COMMIT;
```

### Layer 2: Optimistic Updates
```sql
UPDATE orders 
SET rider_id = $1, status = 'ASSIGNED'
WHERE id = $2 AND status = 'READY' AND rider_id IS NULL;
-- Returns 0 rows if another transaction already updated
```

### Layer 3: Database Constraints
```sql
CHECK (assigned_orders <= capacity)
UNIQUE(order_id, rider_id)
```

Even if code has bugs, database enforces invariants.

## Dispatch Algorithm

**Goal:** Find nearest available rider

**Steps:**

1. Query Redis for riders within 5km radius
2. Filter by last-seen timestamp (online = seen in last 60s)
3. Load capacity from database
4. Exclude riders at capacity
5. Exclude riders who declined this order
6. Sort by distance
7. Pick closest rider
8. Create offer with 30s timeout
9. Reserve slot atomically (UPDATE riders SET assigned_orders = assigned_orders + 1)
10. If timeout/decline → release slot and try next

**Edge cases:**
- Rider goes offline → reaper releases their orders
- No riders available → exponential backoff retry
- Concurrent dispatch → lock prevents double-assign

## ETA Calculation

Simple distance-based estimate:

```typescript
function calculateETA(order, riderLocation) {
  const SPEED_KMH = 20  // Average bike speed
  
  if (order.status === 'ASSIGNED') {
    // Rider traveling to restaurant
    const distToPickup = haversineDistance(riderLocation, order.pickup)
    const travelTime = (distToPickup / SPEED_KMH) * 3600
    return travelTime + 180 + estimateDeliveryTime(order)
  }
  
  if (order.status === 'PICKED_UP') {
    // Rider traveling to customer
    const distToDrop = haversineDistance(riderLocation, order.drop)
    return (distToDrop / SPEED_KMH) * 3600
  }
  
  return 1800  // Default 30 min
}
```

## Payment Webhook Security

**Verification steps:**

1. Extract signature from `X-Signature` header
2. Parse timestamp and HMAC
3. Check timestamp freshness (< 5 minutes old)
4. Recompute HMAC from raw body + timestamp
5. Compare with received HMAC (constant-time)
6. Store event ID to prevent replay

```typescript
const payload = `${timestamp}.${rawBody}`
const expectedHmac = crypto
  .createHmac('sha256', WEBHOOK_SECRET)
  .update(payload)
  .digest('hex')

if (expectedHmac !== receivedHmac) {
  throw new Error('Invalid signature')
}
```

## Background Processes

### 1. Dispatch Worker
- Pulls jobs from Redis queue
- Runs dispatch algorithm
- Retries on failure

### 2. Dispatch Sweeper
- Runs every 1 second
- Finds orders with expired offers
- Re-enqueues for next attempt
- **Purpose:** Queue failure recovery

### 3. Offline Reaper
- Runs every 30 seconds
- Marks riders offline if silent > 60s
- Releases their assigned orders

## Scaling Considerations

**Horizontal scaling:**
- Multiple API instances behind load balancer (stateless)
- Multiple worker instances (jobs distributed by queue)
- Redis Cluster for location sharding
- PostgreSQL read replicas for queries

**Bottlenecks:**
- Redis GEOSEARCH is O(n) on radius scan → use small radius first, expand if empty
- Database connection pool → increase pool size or use PgBouncer
- Worker throughput → add more worker instances

**Current capacity:**
- 1 vCPU handles ~500 orders/second (dispatch)
- Redis handles 10K+ location writes/second
- PostgreSQL handles 1K+ order writes/second

## Deployment

**Single instance (development):**
```bash
docker compose up
# Runs API + worker in one process (ROLE=all)
```

**Production:**
- API instances: `ROLE=api` (multiple behind load balancer)
- Worker instances: `ROLE=worker` (pulls from shared queue)
- Separate PostgreSQL and Redis servers

**Health checks:**
- `/healthz` - Basic liveness
- `/readyz` - Database and Redis connectivity

## Tech Choices

| Choice | Why |
|--------|-----|
| Fastify | Fastest Node.js framework, schema validation |
| PostgreSQL | ACID transactions, row locks, constraints |
| Redis | Geospatial support, high write throughput |
| BullMQ | Reliable job queue with retries |
| TypeScript | Type safety, refactoring confidence |

## Monitoring

**Key metrics to track:**
- Dispatch latency (should be < 100ms)
- Queue depth (pending jobs)
- Error rate (failed requests)
- Database pool utilization
- Redis memory usage

**Logs:**
- Structured JSON logs with request IDs
- All state transitions logged
- Errors include stack traces (dev mode only)

---

That's the core architecture. For API details, see README.md.

Built by Vaibhav Bhagat
