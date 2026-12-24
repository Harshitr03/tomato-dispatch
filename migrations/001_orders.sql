CREATE TABLE restaurants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  lat        double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng        double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL,
  restaurant_id uuid NOT NULL REFERENCES restaurants (id),
  status        text NOT NULL
                CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  total_paise   integer NOT NULL CHECK (total_paise >= 0),
  dropoff_lat   double precision NOT NULL CHECK (dropoff_lat BETWEEN -90 AND 90),
  dropoff_lng   double precision NOT NULL CHECK (dropoff_lng BETWEEN -180 AND 180),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id    uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_no     integer NOT NULL,
  name        text NOT NULL,
  quantity    integer NOT NULL CHECK (quantity > 0),
  price_paise integer NOT NULL CHECK (price_paise >= 0),
  PRIMARY KEY (order_id, line_no)
);
