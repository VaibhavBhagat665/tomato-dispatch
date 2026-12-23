# Design Decisions

## Redis for Location Storage
Rider pings go only to Redis (GEO + sorted set for last-seen), never to Postgres. This scales location writes to tens of thousands per second on one Redis instance, while Postgres would create constant row churn and WAL pressure. The database sweeper reconciles presence after 60s.

## Row Locks + Compare-and-Set
Every order mutation locks the order row first (`FOR UPDATE`), then uses `UPDATE ... WHERE status = expected` for compare-and-set semantics. This serializes all changes to one order and makes races impossible by construction, without optimistic retry loops.

## BullMQ + Database Sweeper
Dispatch jobs go through BullMQ for speed, but a 1-second database sweeper re-enqueues any work the queue lost. The queue is an optimization; correctness comes from the database clock and row locks.

## SSE Over WebSocket
Server-Sent Events are simpler than WebSocket (no protocol upgrade, works through HTTP proxies), and every event carries full state so reconnecting clients don't need replay logs. Good enough for one-way real-time updates.

## Tolerant Input Parsing
The API accepts camelCase and snake_case, multiple coordinate formats, and various field aliases. Input is normalized once at the boundary before validation, so the internal code stays clean.

## Strict Nearest-First Dispatch
Batching and surge only filter or expand the candidate pool. The chosen rider is always the nearest eligible one. This matches the brief literally and keeps the correctness proof simple.

## Deterministic Support Engine
Support answers are built from tool results (database queries) with template rendering, so they're always grounded and correct. The LLM is an optional phrasing layer that runs only if configured and only if its output passes the grounding guard.

## No ORM
Plain SQL with parameterized queries. ORMs hide the actual queries being run, make row locking awkward, and add cognitive overhead for a team debugging race conditions.

## Postgres as Source of Truth
Redis and BullMQ are caches and accelerators. When they restart or lose data, the system recovers from Postgres within seconds. Riders reappear on their next ping, dispatch jobs rebuild from the database sweeper.
