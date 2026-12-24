CREATE TABLE riders (
  id       uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  capacity integer NOT NULL DEFAULT 2 CHECK (capacity > 0)
);

INSERT INTO riders (id) SELECT id FROM users WHERE role = 'rider';

CREATE TABLE offers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id   uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  rider_id   uuid NOT NULL REFERENCES riders (id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX offers_one_live_per_order ON offers (order_id) WHERE status IN ('PENDING', 'ACCEPTED');
CREATE INDEX offers_order_rider_idx ON offers (order_id, rider_id);
CREATE INDEX offers_pending_rider_idx ON offers (rider_id) WHERE status = 'PENDING';
CREATE INDEX orders_active_rider_idx ON orders (rider_id) WHERE status IN ('READY', 'PICKED_UP');
CREATE INDEX orders_waiting_idx ON orders (created_at) WHERE status = 'READY' AND rider_id IS NULL;
