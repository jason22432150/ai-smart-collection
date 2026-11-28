-- M0 request-id idempotency ledger; safe on existing data volumes.
-- Separate from 001_init.sql because docker-entrypoint-initdb.d only runs on empty volumes.
CREATE TABLE IF NOT EXISTS bookmark_ingest_requests (
  owner_id uuid NOT NULL,
  client_request_id text NOT NULL CHECK (char_length(client_request_id) BETWEEN 1 AND 128),
  canonical_url text NOT NULL,
  bookmark_id uuid NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, client_request_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmark_ingest_requests_bookmark
 ON bookmark_ingest_requests(bookmark_id);
