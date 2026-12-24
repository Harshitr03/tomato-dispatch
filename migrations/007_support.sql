ALTER TABLE offers ADD COLUMN accepted_at timestamptz;

CREATE INDEX orders_active_paid_idx ON orders (paid_at)
  WHERE status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP') AND paid_at IS NOT NULL;
CREATE INDEX orders_customer_idx ON orders (customer_id, created_at DESC);
