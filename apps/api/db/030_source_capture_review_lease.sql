-- SOURCE-04b2b: offline review only. No URL or network authority is returned.
-- SOURCE-04b2d2b: keep replayed constraints compatible with the distinct fetch lease in 033.
BEGIN;
ALTER TABLE public.source_capture_jobs ADD COLUMN IF NOT EXISTS lease_id uuid;
ALTER TABLE public.source_capture_jobs ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE public.source_capture_jobs DROP CONSTRAINT IF EXISTS source_capture_jobs_status_check;
ALTER TABLE public.source_capture_jobs ADD CONSTRAINT source_capture_jobs_status_check CHECK(status IN ('AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','POLICY_DENIED','CANCELLED','RETRY_WAIT','VALIDATED','FAILED','CAPTURED'));
ALTER TABLE public.source_capture_jobs DROP CONSTRAINT IF EXISTS source_capture_jobs_lease_check;
ALTER TABLE public.source_capture_jobs ADD CONSTRAINT source_capture_jobs_lease_check CHECK(
 (status IN ('POLICY_REVIEW','FETCH_LEASE') AND lease_id IS NOT NULL AND lease_until IS NOT NULL AND isfinite(lease_until)
  AND lease_until>created_at AND lease_until<=expires_at)
 OR (status NOT IN ('POLICY_REVIEW','FETCH_LEASE') AND lease_id IS NULL AND lease_until IS NULL)
);
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_review_worker') THEN
  CREATE ROLE source_review_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='source_review_worker';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE')
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND
  (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unsafe source review role'; END IF;
END $role$;
GRANT USAGE ON SCHEMA public TO source_review_worker;
-- Called only inside trusted definer functions. Owner -> session/bookmark -> guard.
CREATE OR REPLACE FUNCTION public.source_review_live(j public.source_capture_jobs)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp
AS $body$
BEGIN
 IF j.id IS NULL OR j.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users u WHERE u.id=j.owner_id FOR UPDATE) THEN RETURN false; END IF;
 IF NOT EXISTS(
 SELECT 1 FROM public.bookmarks b JOIN public.auth_users u ON u.id=b.owner_id
 JOIN public.auth_sessions s ON s.user_id=u.id
 WHERE b.id=j.bookmark_id AND b.owner_id=j.owner_id AND s.id=j.session_id
 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL)
 AND u.status='ACTIVE' AND u.admission_status='APPROVED'
 AND EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE'))
 AND NOT EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL'
 AND (u.email_verified_at IS NULL OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text))
 AND j.source_url_sha256=encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex')
 FOR UPDATE OF s,b) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NULL FOR SHARE)
 THEN RETURN false; END IF;
 RETURN j.expires_at>clock_timestamp();
END $body$;
REVOKE ALL ON FUNCTION public.source_review_live(public.source_capture_jobs) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.claim_source_review()
RETURNS TABLE(job_id uuid,lease_id uuid,lease_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; t timestamptz;
BEGIN
 IF session_user<>'source_review_worker' THEN RAISE EXCEPTION 'review denied' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN; END IF;
 t:=clock_timestamp();
 -- Never reissue an expired lease. Terminal rows remain only until intent expiry.
 UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL
 WHERE x.id IN (SELECT q.id FROM public.source_capture_jobs q WHERE q.status='POLICY_REVIEW' AND q.lease_until<=t ORDER BY q.lease_until,q.id LIMIT 100 FOR UPDATE SKIP LOCKED);
 DELETE FROM public.source_capture_jobs x WHERE x.id IN
 (SELECT q.id FROM public.source_capture_jobs q WHERE q.expires_at<=t ORDER BY q.expires_at,q.id LIMIT 100 FOR UPDATE SKIP LOCKED);
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.status='AWAITING_POLICY' AND q.expires_at>t ORDER BY q.created_at,q.id LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 IF NOT public.source_review_live(j) THEN
  UPDATE public.source_capture_jobs x SET status='CANCELLED' WHERE x.id=j.id AND x.status='AWAITING_POLICY';
  RETURN;
 END IF;
 t:=clock_timestamp();
 UPDATE public.source_capture_jobs x SET status='POLICY_REVIEW',lease_id=gen_random_uuid(),lease_until=LEAST(x.expires_at,t+interval '30 seconds')
 WHERE x.id=j.id AND x.status='AWAITING_POLICY' AND x.expires_at>t
 RETURNING x.id,x.lease_id,x.lease_until INTO job_id,lease_id,lease_until;
 IF FOUND THEN RETURN NEXT; END IF;
END $body$;
CREATE OR REPLACE FUNCTION public.check_source_review(p_job uuid,p_lease uuid,p_finish boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE;
BEGIN
 IF session_user<>'source_review_worker' OR p_job IS NULL OR p_lease IS NULL OR p_finish IS NULL
 THEN RAISE EXCEPTION 'review denied' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN false; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='POLICY_REVIEW' AND q.lease_id=p_lease AND q.lease_until>clock_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT public.source_review_live(j) THEN
  UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL WHERE x.id=p_job AND x.lease_id=p_lease;
  RETURN false;
 END IF;
 IF j.lease_until<=clock_timestamp() THEN RETURN false; END IF;
 IF p_finish THEN
  UPDATE public.source_capture_jobs x SET status='POLICY_DENIED',lease_id=NULL,lease_until=NULL WHERE x.id=p_job AND x.status='POLICY_REVIEW' AND x.lease_id=p_lease AND x.lease_until>clock_timestamp();
  RETURN FOUND;
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='POLICY_REVIEW' AND q.lease_id=p_lease AND q.lease_until>clock_timestamp());
END $body$;
REVOKE ALL ON FUNCTION public.claim_source_review(),public.check_source_review(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_source_review(),public.check_source_review(uuid,uuid,boolean) TO source_review_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance')
 AND (has_function_privilege(r.oid,'public.claim_source_review()','EXECUTE') OR has_function_privilege(r.oid,'public.check_source_review(uuid,uuid,boolean)','EXECUTE') OR has_function_privilege(r.oid,'public.source_review_live(public.source_capture_jobs)','EXECUTE')))
 OR has_function_privilege('source_review_worker','public.enqueue_source_capture_job(uuid,uuid,uuid,uuid,text,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('source_review_worker','public.run_snapshot_maintenance(text,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected source review function privilege'; END IF;
END $verify$;
COMMIT;
