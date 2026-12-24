// Postgres schema. Kept as plain SQL so it reads the same in Neon and in PGlite (local/tests).
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL,
  lat           DOUBLE PRECISION NOT NULL,
  lng           DOUBLE PRECISION NOT NULL,
  diet          TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  budget        INTEGER NOT NULL DEFAULT 500 CHECK (budget > 0),
  is_eval       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  city                TEXT NOT NULL,
  cuisine             TEXT NOT NULL,
  description         TEXT NOT NULL,
  description_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  lat                 DOUBLE PRECISION NOT NULL,
  lng                 DOUBLE PRECISION NOT NULL,
  rating              REAL NOT NULL,
  open_hours          TEXT NOT NULL,
  is_open             BOOLEAN NOT NULL,
  price_band          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants(city);

CREATE TABLE IF NOT EXISTS dishes (
  id            TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name          TEXT NOT NULL,
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level   INTEGER NOT NULL,
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  price         INTEGER NOT NULL,
  prep_minutes  INTEGER NOT NULL,
  rating        REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id);

-- One cart per user, one restaurant per cart (enforced in code).
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id  TEXT NOT NULL REFERENCES dishes(id),
  qty      INTEGER NOT NULL CHECK (qty > 0),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id)
);

-- A confirmation id is a server-side promise: "this exact cart, at this total, for this user,
-- until expires_at". place_order consumes it exactly once.
CREATE TABLE IF NOT EXISTS confirmations (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash          TEXT NOT NULL,
  restaurant_id      TEXT NOT NULL,
  items              JSONB NOT NULL,
  total              INTEGER NOT NULL,
  eta_minutes        INTEGER NOT NULL,
  high_value         BOOLEAN NOT NULL,
  high_value_ack_at  TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ NOT NULL,
  used_at            TIMESTAMPTZ,
  order_id           TEXT
);
CREATE INDEX IF NOT EXISTS confirmations_user_idx ON confirmations(user_id);
-- Set when the turn that created a preview actually reached the user (Genie only).
ALTER TABLE confirmations ADD COLUMN IF NOT EXISTS shown_at TIMESTAMPTZ;

-- Group orders (bonus): friends add dishes from a shared link, then the host pulls them into their cart.
CREATE TABLE IF NOT EXISTS group_orders (
  code          TEXT PRIMARY KEY,
  host_user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pulled')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS group_orders_host_idx ON group_orders(host_user_id);

CREATE TABLE IF NOT EXISTS group_items (
  code             TEXT NOT NULL REFERENCES group_orders(code) ON DELETE CASCADE,
  member           TEXT NOT NULL,
  dish_id          TEXT NOT NULL REFERENCES dishes(id),
  qty              INTEGER NOT NULL CHECK (qty > 0),
  member_allergens TEXT[] NOT NULL DEFAULT '{}',
  added_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (code, member, dish_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id    TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id  TEXT UNIQUE NOT NULL,
  items            JSONB NOT NULL,
  total            INTEGER NOT NULL,
  address          TEXT NOT NULL,
  lat              DOUBLE PRECISION NOT NULL,
  lng              DOUBLE PRECISION NOT NULL,
  eta_minutes      INTEGER NOT NULL,
  prep_minutes     INTEGER NOT NULL,
  status           TEXT NOT NULL,
  placed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, placed_at DESC);
`;
