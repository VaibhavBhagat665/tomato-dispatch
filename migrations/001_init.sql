CREATE TABLE users (
  id            uuid PRIMARY KEY,
  role          text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  name          text NOT NULL,
  email         text UNIQUE,
  password_hash text,
  home_lat      double precision CHECK (home_lat BETWEEN -90 AND 90),
  home_lng      double precision CHECK (home_lng BETWEEN -180 AND 180),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE riders (
  id           uuid PRIMARY KEY REFERENCES users(id),
  capacity     int  NOT NULL DEFAULT 2 CHECK (capacity BETWEEN 1 AND 10),
  slots_used   int  NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE','OFFLINE')),
  last_seen_at timestamptz,
  CONSTRAINT slots_within_capacity CHECK (slots_used >= 0 AND slots_used <= capacity)
);

CREATE TABLE orders (
  id               uuid PRIMARY KEY,
  customer_id      uuid NOT NULL REFERENCES users(id),
  restaurant_id    uuid NOT NULL REFERENCES users(id),
  rider_id         uuid REFERENCES riders(id),
  status           text NOT NULL DEFAULT 'PLACED'
                   CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status   text NOT NULL DEFAULT 'UNPAID'
                   CHECK (payment_status IN ('UNPAID','PAID','FAILED','REFUNDED')),
  total_minor      bigint NOT NULL CHECK (total_minor > 0),
  currency         text NOT NULL DEFAULT 'INR',
  items            jsonb NOT NULL DEFAULT '[]',
  pickup_lat       double precision NOT NULL,
  pickup_lng       double precision NOT NULL,
  drop_lat         double precision NOT NULL,
  drop_lng         double precision NOT NULL,
  idempotency_key  text,
  request_hash     text,
  dispatch_state   text NOT NULL DEFAULT 'NONE'
                   CHECK (dispatch_state IN ('NONE','QUEUED','OFFERED','ASSIGNED','EXHAUSTED')),
  dispatch_cycle   int  NOT NULL DEFAULT 0,
  next_dispatch_at timestamptz,
  surge_multiplier numeric(4,2) NOT NULL DEFAULT 1.00,
  batch_id         uuid,
  promised_at      timestamptz,
  paid_at timestamptz, accepted_at timestamptz, ready_at timestamptz, assigned_at timestamptz,
  picked_up_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_only_after_ready
    CHECK (rider_id IS NULL OR status IN ('READY','PICKED_UP','DELIVERED','CANCELLED'))
);

CREATE UNIQUE INDEX orders_idem ON orders(customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX orders_dispatch_due  ON orders(next_dispatch_at) WHERE status = 'READY' AND rider_id IS NULL;
CREATE INDEX orders_rider_active  ON orders(rider_id) WHERE status IN ('READY','PICKED_UP');
CREATE INDEX orders_customer      ON orders(customer_id, created_at DESC);
CREATE INDEX orders_restaurant    ON orders(restaurant_id, created_at DESC);

CREATE TABLE offers (
  id          uuid PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  rider_id    uuid NOT NULL REFERENCES riders(id),
  cycle       int  NOT NULL,
  status      text NOT NULL DEFAULT 'PENDING'
              CHECK (status IN ('PENDING','ACCEPTED','DECLINED','EXPIRED','CANCELLED')),
  distance_m  int  NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE UNIQUE INDEX offers_one_live_per_order ON offers(order_id) WHERE status IN ('PENDING','ACCEPTED');
CREATE INDEX offers_pending_by_rider ON offers(rider_id) WHERE status = 'PENDING';
CREATE INDEX offers_pending_expiry   ON offers(expires_at) WHERE status = 'PENDING';
CREATE INDEX offers_by_order_cycle   ON offers(order_id, cycle);

CREATE TABLE order_events (
  id          bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  type        text NOT NULL,
  from_status text,
  to_status   text,
  actor_id    uuid,
  actor_role  text,
  data        jsonb NOT NULL DEFAULT '{}',
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order ON order_events(order_id, id);

CREATE TABLE payments (
  id               uuid PRIMARY KEY,
  order_id         uuid NOT NULL REFERENCES orders(id),
  provider         text NOT NULL DEFAULT 'mockpay',
  status           text NOT NULL CHECK (status IN ('PENDING','SUCCEEDED','FAILED','REFUNDED')),
  amount_minor     bigint NOT NULL,
  provider_event_id text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payments_one_success ON payments(order_id) WHERE status = 'SUCCEEDED';

CREATE TABLE webhook_events (
  id          text PRIMARY KEY,
  type        text NOT NULL,
  order_id    uuid,
  outcome     text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload     jsonb NOT NULL
);

CREATE TABLE delay_classifications (
  order_id      uuid PRIMARY KEY REFERENCES orders(id),
  reason        text NOT NULL,
  confidence    real NOT NULL,
  delay_seconds int  NOT NULL,
  evidence      jsonb NOT NULL,
  classified_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_queries (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, order_id uuid,
  question text NOT NULL, answer text NOT NULL,
  facts jsonb NOT NULL, tool_calls jsonb NOT NULL, used_llm boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rider_pings (
  rider_id uuid NOT NULL, ts timestamptz NOT NULL,
  lat double precision NOT NULL, lng double precision NOT NULL, speed_mps real, heading real
);
CREATE INDEX rider_pings_rider_ts ON rider_pings(rider_id, ts DESC);
