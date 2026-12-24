ALTER TABLE orders
  ADD COLUMN idempotency_key text,
  ADD COLUMN request_hash text;

UPDATE orders SET idempotency_key = id::text, request_hash = '';

ALTER TABLE orders
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN request_hash SET NOT NULL,
  ADD CONSTRAINT orders_customer_idempotency_key UNIQUE (customer_id, idempotency_key);
