-- Drape prototype schema (Cloudflare D1)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  profile TEXT NOT NULL DEFAULT '{}',   -- JSON: height_cm, build, shop_for, look notes...
  weights TEXT NOT NULL DEFAULT '{}',   -- JSON: learned tag weights from swipes
  refs TEXT NOT NULL DEFAULT '[]'       -- JSON: KV ids of the user's reference photos
);

-- Image bytes live in Workers KV (key = unguessable id). Reference photos are
-- client-downscaled (~150 KB). Generated images expire after 14 days unless liked;
-- dismissed ones are deleted immediately.

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  look_id TEXT NOT NULL,
  scene TEXT NOT NULL,
  image_id TEXT,
  action TEXT,                          -- null (unseen) | 'like' | 'nope'
  model TEXT,
  cost REAL,
  ms INTEGER,
  created_at INTEGER NOT NULL,
  acted_at INTEGER
);
CREATE INDEX IF NOT EXISTS cards_user ON cards(user_id, created_at);

CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  gens INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
