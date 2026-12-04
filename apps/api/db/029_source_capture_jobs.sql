-- SOURCE-04b2a: inert intents only; no worker claim or network permission.
BEGIN;
CREATE TABLE IF NOT EXISTS public.source_capture_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES public.auth_users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
 bookmark_id uuid NOT NULL REFERENCES public.bookmarks(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 source_url_sha256 text NOT NULL CHECK (source_url_sha256 ~ '^[0-9a-f]{64}$'),
 operation text NOT NULL CHECK (operation IN ('INITIAL_CAPTURE','REFRESH_SOURCE')),
 consent text NOT NULL,
 stage text NOT NULL DEFAULT 'ARTICLE' CHECK(stage='ARTICLE'),
 status text NOT NULL DEFAULT 'AWAITING_POLICY' CHECK(status='AWAITING_POLICY'),
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 CHECK ((operation='INITIAL_CAPTURE' AND consent='INITIAL_CAPTURE_PERMISSION')
     OR (operation='REFRESH_SOURCE' AND consent='EXPLICIT_REFRESH_PERMISSION')),
 CHECK (isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at
    AND expires_at<=created_at+interval '5 minutes'),
 UNIQUE(owner_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_source_capture_jobs_expiry ON public.source_capture_jobs(expires_at,id);
CREATE INDEX IF NOT EXISTS idx_source_capture_jobs_owner ON public.source_capture_jobs(owner_id);
-- Only a trusted runtime service may supply verified JWT-derived actor data.
-- This function does not verify a JWT, consent UI or source rights.
CREATE OR REPLACE FUNCTION public.enqueue_source_capture_job(
 p_owner uuid,p_session uuid,p_bookmark uuid,p_request uuid,p_hash text,
 p_operation text,p_consent text,p_token_until timestamptz
) RETURNS TABLE(job_id uuid,status text,expires_at timestamptz,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $body$
DECLARE
 current_time_value timestamptz;
 session_until timestamptz;
 actual_hash text;
 existing public.source_capture_jobs%ROWTYPE;
 deadline timestamptz;
BEGIN
 IF session_user<>'collection_api_runtime' OR p_owner IS NULL OR p_session IS NULL
 OR p_bookmark IS NULL OR p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
 OR p_operation IS NULL OR p_consent IS NULL OR NOT (
  (p_operation='INITIAL_CAPTURE' AND p_consent='INITIAL_CAPTURE_PERMISSION')
  OR (p_operation='REFRESH_SOURCE' AND p_consent='EXPLICIT_REFRESH_PERMISSION'))
 OR p_token_until IS NULL OR NOT isfinite(p_token_until) OR p_token_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
 -- Serialize quota and insertion, including across API instances.
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN
  RAISE EXCEPTION 'capture intent busy' USING ERRCODE='55P03';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE)
 THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
 SELECT s.expires_at,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex')
 INTO session_until,actual_hash
 FROM public.bookmarks b JOIN public.auth_users u ON u.id=b.owner_id
 JOIN public.auth_sessions s ON s.user_id=u.id
 WHERE b.id=p_bookmark AND b.owner_id=p_owner AND s.id=p_session
 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL)
 AND u.status='ACTIVE' AND u.admission_status='APPROVED'
 AND EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE'))
 AND NOT EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL'
  AND (u.email_verified_at IS NULL OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text))
 FOR UPDATE OF s,b;
 IF NOT FOUND OR actual_hash IS DISTINCT FROM p_hash
 THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NULL FOR SHARE)
 THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
 current_time_value:=clock_timestamp();
 deadline:=LEAST(current_time_value+interval '5 minutes',session_until,p_token_until);
 IF deadline<=current_time_value THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
 -- Expired intents cannot authorize work and are reclaimed in bounded batches.
 DELETE FROM public.source_capture_jobs j USING (
  SELECT x.id FROM public.source_capture_jobs x WHERE x.expires_at<=current_time_value
  ORDER BY x.expires_at,x.id LIMIT 100 FOR UPDATE SKIP LOCKED
 ) old WHERE j.id=old.id;
 SELECT * INTO existing FROM public.source_capture_jobs j WHERE j.owner_id=p_owner AND j.request_id=p_request;
 IF FOUND THEN
  IF existing.session_id<>p_session OR existing.bookmark_id<>p_bookmark OR existing.source_url_sha256<>p_hash
  OR existing.operation<>p_operation OR existing.consent<>p_consent OR existing.expires_at<=current_time_value
  THEN RAISE EXCEPTION 'capture intent rejected' USING ERRCODE='42501'; END IF;
  job_id:=existing.id;status:=existing.status;expires_at:=existing.expires_at;created:=false;RETURN NEXT;RETURN;
 END IF;
 IF (SELECT count(*) FROM public.source_capture_jobs)>=1024
 OR (SELECT count(*) FROM public.source_capture_jobs j WHERE j.owner_id=p_owner)>=16
 THEN RAISE EXCEPTION 'capture intent quota' USING ERRCODE='54000'; END IF;
 INSERT INTO public.source_capture_jobs AS j(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
 VALUES(p_owner,p_session,p_bookmark,p_request,p_hash,p_operation,p_consent,current_time_value,deadline)
 RETURNING j.id,j.status,j.expires_at INTO job_id,status,expires_at;
 created:=true;RETURN NEXT;
END;
$body$;
REVOKE ALL ON FUNCTION public.enqueue_source_capture_job(uuid,uuid,uuid,uuid,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enqueue_source_capture_job(uuid,uuid,uuid,uuid,text,text,text,timestamptz) TO collection_api_runtime;
-- Neither the API nor maintenance role may directly inspect or mutate jobs.
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance')
 AND (has_table_privilege(r.oid,'public.source_capture_jobs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,'public.source_capture_jobs','SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unexpected capture queue privileges'; END IF;
END $verify$;
COMMIT;
