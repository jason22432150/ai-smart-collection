-- M0 only: replace demo identity with real auth and ACL in later migrations.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS bookmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  original_url text NOT NULL,
  canonical_url text NOT NULL,
  user_intent text,
  status text NOT NULL DEFAULT 'UNREAD' CHECK(status IN ('UNREAD','IN_PROGRESS','DONE','ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_owner_canonical UNIQUE(owner_id, canonical_url)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_owner_created ON bookmarks(owner_id, created_at DESC);
