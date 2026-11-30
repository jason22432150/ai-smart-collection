-- Preserve the explicitly reserved legacy Demo owner without creating an auth account.
-- Reject inconsistent existing data rather than reassign or delete it.
BEGIN;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='auth_users'::regclass AND conname='auth_users_not_demo_owner') THEN
  ALTER TABLE auth_users ADD CONSTRAINT auth_users_not_demo_owner CHECK (id<>'00000000-0000-4000-8000-000000000001'::uuid);
 END IF;
END $migration$;
ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS auth_owner_id uuid GENERATED ALWAYS AS
 (CASE WHEN owner_id='00000000-0000-4000-8000-000000000001'::uuid THEN NULL ELSE owner_id END) STORED;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_auth_owner_fk') THEN
  ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_auth_owner_fk FOREIGN KEY(auth_owner_id) REFERENCES auth_users(id) ON DELETE RESTRICT;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_owner_id_canonical_unique') THEN
  ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_owner_id_canonical_unique UNIQUE(owner_id,id,canonical_url);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bookmark_ingest_requests'::regclass AND conname='bookmark_requests_owner_bookmark_fk') THEN
  ALTER TABLE bookmark_ingest_requests ADD CONSTRAINT bookmark_requests_owner_bookmark_fk FOREIGN KEY(owner_id,bookmark_id,canonical_url)
   REFERENCES bookmarks(owner_id,id,canonical_url) ON DELETE CASCADE;
 END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS idx_bookmarks_auth_owner ON bookmarks(auth_owner_id);
COMMIT;
