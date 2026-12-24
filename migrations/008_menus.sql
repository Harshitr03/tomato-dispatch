CREATE TABLE menu_items (
  restaurant_id uuid NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  line_no       integer NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL,
  is_veg        boolean NOT NULL,
  price_paise   integer NOT NULL CHECK (price_paise > 0),
  PRIMARY KEY (restaurant_id, name)
);
