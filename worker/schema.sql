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
  acted_at INTEGER,
  prompt TEXT                           -- exact prompt sent to the image model
);
CREATE INDEX IF NOT EXISTS cards_user ON cards(user_id, created_at);

CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  gens INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- "Looks real / looks off" feedback: training data for a future photo-quality
-- (reward) model. A snapshot, so it survives swipes; rated images are kept.
CREATE TABLE IF NOT EXISTS ratings (
  card_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  look_id TEXT NOT NULL,
  image_id TEXT,
  prompt TEXT,
  model TEXT,
  verdict TEXT NOT NULL,                -- 'real' | 'off'
  reasons TEXT NOT NULL DEFAULT '[]',   -- JSON list, e.g. ["weird smile", "stiff pose"]
  note TEXT,
  created_at INTEGER NOT NULL
);
