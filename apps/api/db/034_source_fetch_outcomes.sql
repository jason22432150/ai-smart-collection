-- SOURCE-04b3: validation only; no persisted article or production capture.
BEGIN;
ALTER TABLE public.source_capture_jobs ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.source_capture_jobs ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE public.source_capture_jobs ADD COLUMN IF NOT EXISTS result_code text;
ALTER TABLE public.source_capture_jobs DROP CONSTRAINT IF EXISTS source_capture_jobs_outcome_check;
ALTER TABLE public.source_capture_jobs ADD CONSTRAINT source_capture_jobs_outcome_check CHECK(
 attempt_count BETWEEN 0 AND 3
 AND (result_code IS NULL OR result_code IN ('VALIDATED','HTTP_429','HTTP_503','HTTP_PERMANENT','SNAPSHOT_STORED'))
 AND ((status='RETRY_WAIT' AND attempt_count BETWEEN 1 AND 2 AND next_attempt_at IS NOT NULL
       AND isfinite(next_attempt_at) AND next_attempt_at>created_at AND next_attempt_at<expires_at
       AND result_code IS NOT NULL AND result_code IN ('HTTP_429','HTTP_503'))
      OR (status<>'RETRY_WAIT' AND next_attempt_at IS NULL))
 AND (status<>'VALIDATED' OR (attempt_count>=1 AND result_code IS NOT NULL AND result_code='VALIDATED'))
 AND ((status='CAPTURED' AND attempt_count>=1 AND result_code IS NOT NULL AND result_code='SNAPSHOT_STORED')
      OR (status<>'CAPTURED' AND result_code IS DISTINCT FROM 'SNAPSHOT_STORED'))
 AND (status<>'FAILED' OR (attempt_count>=1 AND result_code IS NOT NULL AND result_code IN ('HTTP_429','HTTP_503','HTTP_PERMANENT')))
);
CREATE OR REPLACE FUNCTION public.finish_source_fetch(
 p_job uuid,p_lease uuid,p_canonical text,p_target text,p_operation text,p_result text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; deadline timestamptz; session_until timestamptz; t timestamptz; retry_at timestamptz; outcome text;
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'fetch outcome denied' USING ERRCODE='42501'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR p_canonical IS NULL OR p_target IS NULL OR p_operation IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$'
 OR p_result IS NULL OR p_result NOT IN ('VALIDATED','HTTP_429','HTTP_503','HTTP_PERMANENT')
 THEN RETURN NULL; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='FETCH_LEASE'
 AND q.lease_id=p_lease AND q.lease_until>clock_timestamp() AND q.attempt_count BETWEEN 1 AND 3
 AND q.source_url_sha256=p_canonical AND q.operation=p_operation;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT public.source_review_live(j) THEN
  UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL WHERE x.id=j.id AND x.lease_id=p_lease;
  RETURN NULL;
 END IF;
 deadline:=public.source_fetch_evidence_until(j,p_target);
 SELECT s.expires_at INTO session_until FROM public.auth_sessions s WHERE s.id=j.session_id AND s.revoked_at IS NULL;
 t:=clock_timestamp();
 IF deadline IS NULL OR deadline<=t OR j.lease_until<=t OR j.expires_at<=t OR session_until IS NULL OR session_until<=t THEN RETURN NULL; END IF;
 IF p_result='VALIDATED' THEN outcome:='VALIDATED';
 ELSIF p_result IN ('HTTP_429','HTTP_503') AND j.attempt_count<3 THEN
  retry_at:=t+CASE WHEN j.attempt_count=1 THEN interval '5 seconds' ELSE interval '10 seconds' END;
  -- Require a full 12-second transport window within remaining authorization.
  IF retry_at+interval '12 seconds'<LEAST(j.expires_at,deadline,session_until) THEN outcome:='RETRY_WAIT';
  ELSE outcome:='FAILED';retry_at:=NULL; END IF;
 ELSE outcome:='FAILED'; END IF;
 UPDATE public.source_capture_jobs x SET status=outcome,lease_id=NULL,lease_until=NULL,
 next_attempt_at=retry_at,result_code=p_result
 WHERE x.id=j.id AND x.status='FETCH_LEASE' AND x.lease_id=p_lease AND x.lease_until>clock_timestamp();
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN outcome;
END $body$;
REVOKE ALL ON FUNCTION public.finish_source_fetch(uuid,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.finish_source_fetch(uuid,uuid,text,text,text,text) TO source_fetch_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND has_function_privilege(r.oid,'public.finish_source_fetch(uuid,uuid,text,text,text,text)','EXECUTE'))
 THEN RAISE EXCEPTION 'unexpected fetch outcome privileges'; END IF;
END $verify$;
COMMIT;
