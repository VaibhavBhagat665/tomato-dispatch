# Tomato - Food Delivery Dispatch System

A production-ready food delivery backend with nearest-rider dispatch, real-time tracking, and AI-powered support.

## Features

- **Race-safe dispatch**: Never assigns one order to two riders
- **Real-time tracking**: Server-Sent Events with live ETA updates
- **Payment webhooks**: HMAC-verified webhook processing
- **AI support**: Grounded answers from order data
- **Zero cost**: Runs on Render's free tier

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
Customer/Restaurant/Rider Apps → Tomato API → PostgreSQL (source of truth)
                                            → Redis (location, queues)
                                            → BullMQ (dispatch jobs)
```

## API Documentation

OpenAPI documentation available at `/docs` when running.

## Deployment

Deploy to Render using the included `render.yaml`:

1. Create account at render.com (free, no card required)
2. New → Blueprint
3. Select this repository
4. Set environment secrets in dashboard

## Tech Stack

- **Runtime**: Node.js 24, TypeScript (strict mode)
- **API**: Fastify 5, Zod validation, OpenAPI docs
- **Data**: PostgreSQL 16, Redis 7, BullMQ
- **Auth**: JWT (HS256), scrypt password hashing

## Project Status

🚧 Under active development

## License

MIT
