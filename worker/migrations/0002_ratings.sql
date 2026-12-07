-- Run once on databases created before ratings existed:
--   npx wrangler d1 execute drape --remote --file worker/migrations/0002_ratings.sql
ALTER TABLE cards ADD COLUMN prompt TEXT;
CREATE TABLE IF NOT EXISTS ratings (
  card_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  look_id TEXT NOT NULL,
  image_id TEXT,
  prompt TEXT,
  model TEXT,
  verdict TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_at INTEGER NOT NULL
);
