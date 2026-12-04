-- SOURCE-03e1: conservative restore guard. Run migrations and quarantine
-- in an isolated restore target before any application connection.
BEGIN;
CREATE TABLE IF NOT EXISTS source_storage_restore_guard (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 quarantined_at timestamptz CHECK (quarantined_at IS NULL OR isfinite(quarantined_at))
);
INSERT INTO source_storage_restore_guard(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION enforce_source_restore_guard_monotonic()
RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'source restore guard cannot be deleted' USING ERRCODE='23514';
 END IF;
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 IF OLD.quarantined_at IS NOT NULL OR NEW.quarantined_at IS NULL
    OR NEW.quarantined_at>clock_timestamp() OR NEW.singleton IS DISTINCT FROM OLD.singleton
 THEN RAISE EXCEPTION 'source restore quarantine cannot be reversed' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$body$;
DROP TRIGGER IF EXISTS source_restore_guard_monotonic ON source_storage_restore_guard;
CREATE TRIGGER source_restore_guard_monotonic BEFORE UPDATE OR DELETE ON source_storage_restore_guard
 FOR EACH ROW EXECUTE FUNCTION enforce_source_restore_guard_monotonic();
-- Guard is not a detector of pg_restore or privileged DDL/TRUNCATE.
-- A fresh database or old backup lacking this table starts unquarantined
-- after migration. Restore orchestration MUST close the guard before exposure.
COMMIT;
