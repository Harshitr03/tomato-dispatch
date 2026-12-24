ALTER TABLE orders
  ADD COLUMN rider_id uuid REFERENCES users (id),
  ADD CONSTRAINT orders_picked_up_needs_rider
    CHECK (status NOT IN ('PICKED_UP', 'DELIVERED') OR rider_id IS NOT NULL);

CREATE TABLE order_status_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  actor_id    uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_status_history_order_idx ON order_status_history (order_id, id);
