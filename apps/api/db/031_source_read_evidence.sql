-- SOURCE-04b2d1: evidence only, not a production network grant.
BEGIN;
CREATE TABLE IF NOT EXISTS public.source_read_evidence (
 owner_id uuid NOT NULL REFERENCES public.auth_users(id) ON DELETE CASCADE,
 canonical_url_sha256 text NOT NULL CHECK(canonical_url_sha256 ~ '^[0-9a-f]{64}$'),
 target_url_sha256 text NOT NULL CHECK(target_url_sha256 ~ '^[0-9a-f]{64}$'),
 operation text NOT NULL CHECK(operation IN ('INITIAL_CAPTURE','REFRESH_SOURCE')),
 basis text NOT NULL CHECK(basis IN ('OWNER_AUTHORIZED','LICENSE_PERMITS_TRANSIENT_READ')),
 evidence_reference text NOT NULL CHECK(evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'),
 issued_at timestamptz NOT NULL,
 valid_until timestamptz NOT NULL,
 revoked_at timestamptz,
 PRIMARY KEY(owner_id,canonical_url_sha256,target_url_sha256,operation),
 CHECK(isfinite(issued_at) AND isfinite(valid_until) AND valid_until>issued_at AND valid_until<=issued_at+interval '720 hours'),
 CHECK(revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=issued_at))
);
CREATE OR REPLACE FUNCTION public.enforce_source_read_evidence_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>clock_timestamp()
 OR ROW(NEW.owner_id,NEW.canonical_url_sha256,NEW.target_url_sha256,NEW.operation,NEW.basis,NEW.evidence_reference,NEW.issued_at,NEW.valid_until)
 IS DISTINCT FROM ROW(OLD.owner_id,OLD.canonical_url_sha256,OLD.target_url_sha256,OLD.operation,OLD.basis,OLD.evidence_reference,OLD.issued_at,OLD.valid_until)
 THEN RAISE EXCEPTION 'read evidence immutable except revocation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $body$;
DROP TRIGGER IF EXISTS source_read_evidence_immutable ON public.source_read_evidence;
CREATE TRIGGER source_read_evidence_immutable BEFORE UPDATE ON public.source_read_evidence
FOR EACH ROW EXECUTE FUNCTION public.enforce_source_read_evidence_immutable();
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_fetch_worker') THEN
  CREATE ROLE source_fetch_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='source_fetch_worker';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE')
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
 AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unsafe source fetch role'; END IF;
END $role$;
GRANT USAGE ON SCHEMA public TO source_fetch_worker;
-- This check deliberately uses the existing OFFLINE lease solely as an evidence
-- test context. It grants neither a runnable lease nor a URL nor network access.
CREATE OR REPLACE FUNCTION public.check_source_read_evidence(
 p_job uuid,p_lease uuid,p_canonical text,p_target text,p_operation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; matched integer; t timestamptz;
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'read evidence denied' USING ERRCODE='42501'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR p_canonical IS NULL OR p_target IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$'
 OR p_operation IS NULL OR p_operation NOT IN ('INITIAL_CAPTURE','REFRESH_SOURCE') THEN RETURN false; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN false; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='POLICY_REVIEW'
 AND q.lease_id=p_lease AND q.lease_until>clock_timestamp()
 AND q.source_url_sha256=p_canonical AND q.operation=p_operation;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT public.source_review_live(j) THEN RETURN false; END IF;
 -- Both the original and each exact redirect target require live evidence.
 -- Lock existing evidence until the end of this transaction; never hold it
 -- across DNS or HTTP. The later egress layer must recheck before each hop.
 SELECT count(*) INTO matched FROM (
  SELECT e.target_url_sha256 FROM public.source_read_evidence e
  WHERE e.owner_id=j.owner_id AND e.canonical_url_sha256=p_canonical
  AND e.operation=j.operation AND e.target_url_sha256 IN (p_canonical,p_target)
  AND e.revoked_at IS NULL AND e.issued_at<=clock_timestamp() AND e.valid_until>clock_timestamp()
  ORDER BY e.target_url_sha256 FOR SHARE
 ) AS locked;
 IF matched<>(CASE WHEN p_canonical=p_target THEN 1 ELSE 2 END) THEN RETURN false; END IF;
 t:=clock_timestamp();
 RETURN j.lease_until>t AND j.expires_at>t AND
 (SELECT count(*) FROM public.source_read_evidence e
 WHERE e.owner_id=j.owner_id AND e.canonical_url_sha256=p_canonical AND e.operation=j.operation
 AND e.target_url_sha256 IN (p_canonical,p_target) AND e.revoked_at IS NULL AND e.issued_at<=t AND e.valid_until>t)=matched;
END $body$;
REVOKE ALL ON FUNCTION public.check_source_read_evidence(uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_source_read_evidence(uuid,uuid,text,text,text) TO source_fetch_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance','source_review_worker')
 AND (has_table_privilege(r.oid,'public.source_read_evidence','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,'public.source_read_evidence','SELECT,INSERT,UPDATE,REFERENCES')
 OR has_function_privilege(r.oid,'public.check_source_read_evidence(uuid,uuid,text,text,text)','EXECUTE')))
 OR has_function_privilege('source_fetch_worker','public.claim_source_review()','EXECUTE')
 OR has_function_privilege('source_fetch_worker','public.check_source_review(uuid,uuid,boolean)','EXECUTE')
 OR has_function_privilege('source_fetch_worker','public.source_review_live(public.source_capture_jobs)','EXECUTE')
 OR has_function_privilege('source_fetch_worker','public.enqueue_source_capture_job(uuid,uuid,uuid,uuid,text,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('source_fetch_worker','public.run_snapshot_maintenance(text,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected source read evidence privileges'; END IF;
END $verify$;
COMMIT;
