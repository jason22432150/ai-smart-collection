-- SOURCE-03d2c2: independently retained provenance from trusted capture.
-- Legacy rows deliberately remain NULL; never infer redirect provenance.
BEGIN;
ALTER TABLE content_snapshots ADD COLUMN IF NOT EXISTS final_url_sha256 text
 CHECK (final_url_sha256 ~ '^[0-9a-f]{64}$');
CREATE OR REPLACE FUNCTION enforce_snapshot_provenance_immutable()
RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
 IF NEW.final_url_sha256 IS DISTINCT FROM OLD.final_url_sha256 THEN
  RAISE EXCEPTION 'snapshot provenance cannot be changed or backfilled' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$body$;
DROP TRIGGER IF EXISTS content_snapshots_provenance_immutable ON content_snapshots;
CREATE TRIGGER content_snapshots_provenance_immutable BEFORE UPDATE ON content_snapshots
 FOR EACH ROW EXECUTE FUNCTION enforce_snapshot_provenance_immutable();
COMMIT;
