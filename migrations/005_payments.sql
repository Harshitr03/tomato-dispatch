ALTER TABLE orders ADD COLUMN paid_at timestamptz;

UPDATE orders SET paid_at = created_at WHERE status NOT IN ('PLACED', 'CANCELLED');

ALTER TABLE orders
  ADD CONSTRAINT orders_accepted_needs_payment
    CHECK (status IN ('PLACED', 'CANCELLED') OR paid_at IS NOT NULL);

CREATE TABLE payment_events (
  id           text PRIMARY KEY,
  order_id     uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  amount_paise integer NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX payment_events_order_idx ON payment_events (order_id);
