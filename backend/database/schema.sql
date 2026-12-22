-- Olive Restaurant schema. Every statement is idempotent, so it is safe to run on every start.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,                 -- bcrypt hash, never the password
  role          TEXT    NOT NULL DEFAULT 'admin' CHECK (role IN ('admin')),
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_items (
  id            TEXT PRIMARY KEY,
  name          TEXT    NOT NULL,
  category      TEXT    NOT NULL,
  price         INTEGER NOT NULL CHECK (price >= 0),
  is_veg        INTEGER NOT NULL DEFAULT 0,
  description   TEXT    NOT NULL DEFAULT '',
  image         TEXT    NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_menu_category ON menu_items(category);

CREATE TABLE IF NOT EXISTS todays_specials (
  id             TEXT PRIMARY KEY,
  title          TEXT    NOT NULL,
  description    TEXT    NOT NULL DEFAULT '',
  original_price INTEGER NOT NULL DEFAULT 0,
  special_price  INTEGER NOT NULL CHECK (special_price >= 0),
  tag            TEXT    NOT NULL DEFAULT '',
  image          TEXT    NOT NULL DEFAULT '',
  active         INTEGER NOT NULL DEFAULT 1,
  created_at_ms  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL                              -- JSON
);

CREATE TABLE IF NOT EXISTS orders (
  id                  TEXT PRIMARY KEY,            -- derived from (uid, idempotency key): retries never duplicate
  uid                 TEXT    NOT NULL,
  order_code          TEXT    NOT NULL UNIQUE,
  customer_name       TEXT    NOT NULL,
  customer_phone      TEXT    NOT NULL,
  status              TEXT    NOT NULL,
  payment_method      TEXT    NOT NULL CHECK (payment_method IN ('online', 'cod')),
  payment_status      TEXT    NOT NULL,
  total_amount        INTEGER NOT NULL,
  razorpay_order_id   TEXT,
  razorpay_payment_id TEXT,
  created_at_ms       INTEGER NOT NULL,
  updated_at_ms       INTEGER NOT NULL,
  data                TEXT    NOT NULL             -- JSON: items, address, totals, status history ...
);
CREATE INDEX IF NOT EXISTS idx_orders_uid ON orders(uid);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_rzp ON orders(razorpay_order_id) WHERE razorpay_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS feedback (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  email          TEXT    NOT NULL,
  overall_rating INTEGER NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  comments       TEXT    NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  created_at_str TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS reservations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  uid            TEXT,
  name           TEXT    NOT NULL,
  phone          TEXT    NOT NULL,
  date           TEXT    NOT NULL,                  -- YYYY-MM-DD
  time           TEXT    NOT NULL,
  guests         INTEGER NOT NULL CHECK (guests BETWEEN 1 AND 50),
  notes          TEXT    NOT NULL DEFAULT '',
  status         TEXT    NOT NULL DEFAULT 'Confirmed',
  created_at_ms  INTEGER NOT NULL,
  created_at_str TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_res_uid  ON reservations(uid);
CREATE INDEX IF NOT EXISTS idx_res_date ON reservations(date);

CREATE TABLE IF NOT EXISTS loyalty_members (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  phone             TEXT    NOT NULL UNIQUE,
  name              TEXT    NOT NULL,
  visits            INTEGER NOT NULL DEFAULT 0,
  free_meals_earned INTEGER NOT NULL DEFAULT 0,
  birthday_month    TEXT    NOT NULL DEFAULT '',
  last_order_code   TEXT
);

CREATE TABLE IF NOT EXISTS marketing_leads (
  phone          TEXT PRIMARY KEY,                  -- one welcome offer per phone number
  name           TEXT    NOT NULL,
  consent        INTEGER NOT NULL DEFAULT 1,
  offer_code     TEXT    NOT NULL,
  source         TEXT    NOT NULL DEFAULT '',
  created_at_ms  INTEGER NOT NULL,
  created_at_str TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS festival_campaigns (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  data          TEXT    NOT NULL,                   -- JSON
  created_at_ms INTEGER NOT NULL
);
