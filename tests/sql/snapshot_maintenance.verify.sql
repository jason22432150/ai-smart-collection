-- Disposable CI database only.
BEGIN;
DO $test$
BEGIN
 IF (SELECT count(*) FROM content_snapshots WHERE owner_id='e0000000-0000-4000-8000-000000000301')<>1 OR
 NOT EXISTS(SELECT 1 FROM content_snapshots WHERE id='e0000000-0000-4000-8000-000000000305')
 THEN RAISE EXCEPTION 'worker did not preserve exactly the valid snapshot'; END IF;
 IF NOT EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id='e0000000-0000-4000-8000-000000000301' AND raw_content_sha256=repeat('b',64) AND revoked_at IS NOT NULL)
 THEN RAISE EXCEPTION 'worker removed revocation tombstone'; END IF;
 IF NOT EXISTS(SELECT 1 FROM bookmarks WHERE id='e0000000-0000-4000-8000-000000000302')
 THEN RAISE EXCEPTION 'worker removed bookmark'; END IF;
END $test$;
DELETE FROM bookmarks WHERE owner_id='e0000000-0000-4000-8000-000000000301';
DELETE FROM auth_users WHERE id='e0000000-0000-4000-8000-000000000301';
COMMIT;
