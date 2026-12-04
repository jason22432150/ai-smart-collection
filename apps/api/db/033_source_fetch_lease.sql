-- SOURCE-04b2d2b: separate fetch reservation; no network execution enabled.
BEGIN;
-- Private helper: caller holds queue advisory lock and has revalidated actor.
CREATE OR REPLACE FUNCTION public.source_fetch_evidence_until(j public.source_capture_jobs,p_target text)
RETURNS timestamptz LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE matched integer; deadline timestamptz; t timestamptz;
BEGIN
 SELECT count(*),min(v.valid_until) INTO matched,deadline FROM (
  SELECT e.valid_until FROM public.source_read_evidence e
  WHERE e.owner_id=j.owner_id AND e.canonical_url_sha256=j.source_url_sha256
  AND e.operation=j.operation AND e.target_url_sha256 IN (j.source_url_sha256,p_target)
  AND e.revoked_at IS NULL AND e.issued_at<=clock_timestamp() AND e.valid_until>clock_timestamp()
  ORDER BY e.target_url_sha256 FOR SHARE
 ) v;
 t:=clock_timestamp();
 IF matched<>(CASE WHEN j.source_url_sha256=p_target THEN 1 ELSE 2 END)
 OR deadline IS NULL OR deadline<=t THEN RETURN NULL; END IF;
 RETURN deadline;
END $body$;
REVOKE ALL ON FUNCTION public.source_fetch_evidence_until(public.source_capture_jobs,text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.claim_source_fetch()
RETURNS TABLE(job_id uuid,lease_id uuid,lease_until timestamptz,canonical_url text,operation text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; t timestamptz; rights_until timestamptz; session_until timestamptz; source text;
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'fetch lease denied' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN; END IF;
 t:=clock_timestamp();
 UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL
 WHERE x.id IN (SELECT q.id FROM public.source_capture_jobs q WHERE q.status='FETCH_LEASE' AND q.lease_until<=t ORDER BY q.lease_until,q.id LIMIT 100 FOR UPDATE SKIP LOCKED);
 DELETE FROM public.source_capture_jobs x WHERE x.id IN
 (SELECT q.id FROM public.source_capture_jobs q WHERE q.expires_at<=t ORDER BY q.expires_at,q.id LIMIT 100 FOR UPDATE SKIP LOCKED);
 IF (SELECT count(*) FROM public.source_capture_jobs q WHERE q.status='FETCH_LEASE')>=4 THEN RETURN; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q
 WHERE (q.status='AWAITING_POLICY' OR (q.status='RETRY_WAIT' AND q.next_attempt_at<=t)) AND q.attempt_count<3 AND q.expires_at>t
 AND NOT EXISTS(SELECT 1 FROM public.source_capture_jobs a WHERE a.owner_id=q.owner_id AND a.status='FETCH_LEASE')
 AND EXISTS(SELECT 1 FROM public.source_read_evidence e WHERE e.owner_id=q.owner_id
 AND e.canonical_url_sha256=q.source_url_sha256 AND e.target_url_sha256=q.source_url_sha256
 AND e.operation=q.operation AND e.revoked_at IS NULL AND e.issued_at<=t AND e.valid_until>t)
 ORDER BY q.created_at,q.id LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 IF NOT public.source_review_live(j) THEN
  UPDATE public.source_capture_jobs x SET status='CANCELLED',next_attempt_at=NULL WHERE x.id=j.id AND x.status IN ('AWAITING_POLICY','RETRY_WAIT');
  RETURN;
 END IF;
 rights_until:=public.source_fetch_evidence_until(j,j.source_url_sha256);
 IF rights_until IS NULL THEN RETURN; END IF;
 SELECT b.canonical_url INTO source FROM public.bookmarks b WHERE b.id=j.bookmark_id AND b.owner_id=j.owner_id;
 IF NOT FOUND OR source IS NULL OR char_length(source)>2048 THEN RETURN; END IF;
 SELECT s.expires_at INTO session_until FROM public.auth_sessions s WHERE s.id=j.session_id AND s.revoked_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 t:=clock_timestamp();
 UPDATE public.source_capture_jobs x SET status='FETCH_LEASE',lease_id=gen_random_uuid(),attempt_count=x.attempt_count+1,next_attempt_at=NULL,result_code=NULL,
 lease_until=LEAST(x.expires_at,rights_until,session_until,t+interval '30 seconds')
 WHERE x.id=j.id AND x.status IN ('AWAITING_POLICY','RETRY_WAIT') AND x.attempt_count<3 AND x.expires_at>t AND rights_until>t AND session_until>t
 RETURNING x.id,x.lease_id,x.lease_until,x.operation INTO job_id,lease_id,lease_until,operation;
 IF FOUND THEN canonical_url:=source; RETURN NEXT; END IF;
END $body$;
CREATE OR REPLACE FUNCTION public.check_source_fetch(p_job uuid,p_lease uuid,p_canonical text,p_target text,p_operation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; deadline timestamptz; t timestamptz;
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'fetch lease denied' USING ERRCODE='42501'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR p_canonical IS NULL OR p_target IS NULL OR p_operation IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN false; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='FETCH_LEASE'
 AND q.lease_id=p_lease AND q.lease_until>clock_timestamp()
 AND q.source_url_sha256=p_canonical AND q.operation=p_operation;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT public.source_review_live(j) THEN
  UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL WHERE x.id=j.id AND x.lease_id=p_lease;
  RETURN false;
 END IF;
 deadline:=public.source_fetch_evidence_until(j,p_target);
 t:=clock_timestamp();
 RETURN COALESCE(deadline>t AND j.lease_until>t AND j.expires_at>t AND EXISTS(
  SELECT 1 FROM public.auth_sessions s WHERE s.id=j.session_id AND s.revoked_at IS NULL AND s.expires_at>t),false);
END $body$;
-- Abandon only; no completion or snapshot authorization yet.
CREATE OR REPLACE FUNCTION public.cancel_source_fetch(p_job uuid,p_lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'fetch lease denied' USING ERRCODE='42501'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN false; END IF;
 UPDATE public.source_capture_jobs x SET status='CANCELLED',lease_id=NULL,lease_until=NULL
 WHERE x.id=p_job AND x.status='FETCH_LEASE' AND x.lease_id=p_lease;
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION public.claim_source_fetch(),public.check_source_fetch(uuid,uuid,text,text,text),public.cancel_source_fetch(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_source_fetch(),public.check_source_fetch(uuid,uuid,text,text,text),public.cancel_source_fetch(uuid,uuid) TO source_fetch_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND (has_function_privilege(r.oid,'public.claim_source_fetch()','EXECUTE')
 OR has_function_privilege(r.oid,'public.check_source_fetch(uuid,uuid,text,text,text)','EXECUTE')
 OR has_function_privilege(r.oid,'public.cancel_source_fetch(uuid,uuid)','EXECUTE')
 OR has_function_privilege(r.oid,'public.source_fetch_evidence_until(public.source_capture_jobs,text)','EXECUTE')))
 OR has_function_privilege('source_fetch_worker','public.source_fetch_evidence_until(public.source_capture_jobs,text)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected fetch lease privileges'; END IF;
END $verify$;
COMMIT;
