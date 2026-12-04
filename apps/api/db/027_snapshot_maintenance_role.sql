-- SOURCE-04a1: dedicated cluster role, no direct content/table permissions.
BEGIN;
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='snapshot_maintenance') THEN
  CREATE ROLE snapshot_maintenance NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='snapshot_maintenance';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 THEN RAISE EXCEPTION 'unsafe maintenance role'; END IF;
 -- Reject unexpected existing grants instead of silently taking over a role
 -- that might be owned/used by another application.
 IF has_schema_privilege(r.oid,'public','CREATE') OR EXISTS(
  SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
  AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
 ) THEN RAISE EXCEPTION 'unexpected maintenance data privileges'; END IF;
END $role$;
CREATE OR REPLACE FUNCTION public.run_snapshot_maintenance(kind text,batch_size integer)
RETURNS TABLE(outcome text,deleted integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp
AS $body$
BEGIN
 IF session_user<>'snapshot_maintenance' OR kind IS NULL OR kind NOT IN ('expired','revoked')
 OR batch_size IS NULL OR batch_size<1 OR batch_size>1000
 THEN RAISE EXCEPTION 'invalid maintenance operation' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,306) THEN
  outcome:='busy';deleted:=0;RETURN NEXT;RETURN;
 END IF;
 IF kind='expired' THEN
  WITH candidate AS (
   SELECT s.id FROM public.content_snapshots s WHERE s.retention_until<=transaction_timestamp()
   ORDER BY s.retention_until,s.id LIMIT batch_size FOR UPDATE OF s SKIP LOCKED
  )
  DELETE FROM public.content_snapshots s USING candidate c
  WHERE s.id=c.id AND s.retention_until<=transaction_timestamp();
 ELSE
  WITH candidate AS (
   SELECT s.id FROM public.content_snapshots s WHERE EXISTS (
    SELECT 1 FROM public.source_storage_rights r WHERE r.owner_id=s.owner_id
    AND r.canonical_url_sha256=encode(sha256(convert_to(s.canonical_url,'UTF8')),'hex')
    AND r.raw_content_sha256=s.raw_content_sha256 AND r.revoked_at IS NOT NULL
   ) ORDER BY s.id LIMIT batch_size FOR UPDATE OF s SKIP LOCKED
  )
  DELETE FROM public.content_snapshots s USING candidate c WHERE s.id=c.id AND EXISTS (
   SELECT 1 FROM public.source_storage_rights r WHERE r.owner_id=s.owner_id
   AND r.canonical_url_sha256=encode(sha256(convert_to(s.canonical_url,'UTF8')),'hex')
   AND r.raw_content_sha256=s.raw_content_sha256 AND r.revoked_at IS NOT NULL
  );
 END IF;
 GET DIAGNOSTICS deleted=ROW_COUNT;
 outcome:='completed';RETURN NEXT;
END;
$body$;
REVOKE ALL ON FUNCTION public.run_snapshot_maintenance(text,integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO snapshot_maintenance;
GRANT EXECUTE ON FUNCTION public.run_snapshot_maintenance(text,integer) TO snapshot_maintenance;
-- Password and LOGIN are deliberately separate from the normal migration.
COMMIT;
