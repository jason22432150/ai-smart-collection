-- SOURCE-03a: private, bounded, expiring article snapshots; no production writer.
BEGIN;
CREATE TABLE IF NOT EXISTS content_snapshots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE RESTRICT,
 bookmark_id uuid NOT NULL,
 canonical_url text NOT NULL CHECK (char_length(canonical_url) BETWEEN 1 AND 2048 AND canonical_url LIKE 'https://%'),
 operation text NOT NULL CHECK (operation IN ('INITIAL_CAPTURE','REFRESH_SOURCE')),
 capture_method text NOT NULL CHECK (capture_method IN ('HTML_ARTICLE','HTML_MAIN','PLAIN_TEXT','METADATA_ONLY')),
 parser_version integer NOT NULL CHECK (parser_version > 0),
 raw_content_sha256 text NOT NULL CHECK (raw_content_sha256 ~ '^[0-9a-f]{64}$'),
 captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 retention_until timestamptz NOT NULL,
 rights_status text NOT NULL CHECK (rights_status='STORAGE_APPROVED'),
 rights_basis text NOT NULL CHECK (rights_basis IN ('OWNER_AUTHORIZED','LICENSE_PERMITS_STORAGE')),
 rights_reference text NOT NULL CHECK (char_length(rights_reference) BETWEEN 1 AND 256 AND char_length(btrim(rights_reference))>0),
 access_scope text NOT NULL DEFAULT 'PRIVATE' CHECK (access_scope='PRIVATE'),
 content_trust text NOT NULL DEFAULT 'UNTRUSTED_SOURCE' CHECK (content_trust='UNTRUSTED_SOURCE'),
 coverage text NOT NULL CHECK (coverage IN ('PARTIAL','NONE')),
 title text CHECK (title IS NULL OR char_length(title) BETWEEN 1 AND 512),
 description text CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 2048),
 author text CHECK (author IS NULL OR char_length(author) BETWEEN 1 AND 256),
 source_published_at text CHECK (source_published_at IS NULL OR char_length(source_published_at) BETWEEN 10 AND 64),
 article_text text CHECK (article_text IS NULL OR char_length(article_text) BETWEEN 1 AND 64000),
 truncated boolean NOT NULL DEFAULT false,
 CONSTRAINT content_snapshots_owner_bookmark_fk FOREIGN KEY(owner_id,bookmark_id,canonical_url)
  REFERENCES bookmarks(owner_id,id,canonical_url) ON DELETE CASCADE,
 CONSTRAINT content_snapshots_private_version_unique UNIQUE(owner_id,bookmark_id,raw_content_sha256,parser_version),
 CONSTRAINT content_snapshots_retention_check CHECK (isfinite(captured_at) AND isfinite(retention_until) AND retention_until>captured_at AND retention_until<=captured_at+interval '30 days'),
 CONSTRAINT content_snapshots_coverage_consistency_check CHECK (
  (coverage='PARTIAL' AND article_text IS NOT NULL AND capture_method IN ('HTML_ARTICLE','HTML_MAIN','PLAIN_TEXT'))
  OR (coverage='NONE' AND article_text IS NULL AND capture_method='METADATA_ONLY' AND NOT truncated AND (title IS NOT NULL OR description IS NOT NULL OR author IS NOT NULL OR source_published_at IS NOT NULL))
 )
);
CREATE INDEX IF NOT EXISTS idx_content_snapshots_owner_bookmark_time ON content_snapshots(owner_id,bookmark_id,captured_at DESC,id);
CREATE INDEX IF NOT EXISTS idx_content_snapshots_expiry ON content_snapshots(retention_until);
-- No public read endpoint; later storage service must enforce live account/session,
-- explicit rights, expiry and owner filters. Do not mistake FK for read ACL.
COMMIT;
