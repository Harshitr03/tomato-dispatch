CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE,
  password_hash text,
  role          text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO users (id, role) SELECT id, 'restaurant' FROM restaurants;
INSERT INTO users (id, role) SELECT DISTINCT customer_id, 'customer' FROM orders;

-- A restaurant's id is its user id.
ALTER TABLE restaurants
  ALTER COLUMN id DROP DEFAULT,
  ADD CONSTRAINT restaurants_user_fkey FOREIGN KEY (id) REFERENCES users (id);

ALTER TABLE orders
  ADD CONSTRAINT orders_customer_fkey FOREIGN KEY (customer_id) REFERENCES users (id);
