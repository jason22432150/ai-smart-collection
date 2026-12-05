-- SOURCE-04i: requests are not grants; a trusted operator must approve each.
BEGIN;
CREATE TABLE IF NOT EXISTS public.source_ai_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES public.auth_users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
 bookmark_id uuid NOT NULL REFERENCES public.bookmarks(id) ON DELETE CASCADE,
 snapshot_id uuid NOT NULL REFERENCES public.content_snapshots(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 provider_key text NOT NULL CHECK(provider_key='local-openai'),
 model_key text NOT NULL CHECK(model_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
 consent text NOT NULL CHECK(consent='EXPLICIT_AI_ANALYSIS_PERMISSION'),
 result_consent text NOT NULL CHECK(result_consent='EXPLICIT_AI_RESULT_STORAGE_PERMISSION'),
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 grant_id uuid UNIQUE REFERENCES public.source_ai_grants(id) ON DELETE CASCADE,
 dispatch_id uuid,
 dispatch_until timestamptz,
 finished_at timestamptz,
 analysis_id uuid REFERENCES public.source_ai_results(id) ON DELETE CASCADE,
 UNIQUE(owner_id,request_id),
 CHECK(isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at AND expires_at<=created_at+interval '5 minutes'),
 CHECK((dispatch_id IS NULL AND dispatch_until IS NULL) OR (grant_id IS NOT NULL AND dispatch_id IS NOT NULL AND dispatch_until IS NOT NULL AND dispatch_until<=expires_at)),
 CHECK(finished_at IS NULL OR (dispatch_id IS NOT NULL AND finished_at<=dispatch_until)),
 CHECK(analysis_id IS NULL OR finished_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_source_ai_jobs_dispatch ON public.source_ai_jobs(provider_key,model_key,created_at,id) WHERE dispatch_id IS NULL AND grant_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public.source_ai_job_status(j public.source_ai_jobs)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE g public.source_ai_grants%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
 IF j.grant_id IS NOT NULL THEN
  SELECT * INTO g FROM public.source_ai_grants WHERE id=j.grant_id FOR SHARE;
  IF NOT FOUND OR g.revoked_at IS NOT NULL THEN RETURN 'REVOKED'; END IF;
 END IF;
 IF j.finished_at IS NOT NULL THEN RETURN CASE WHEN j.analysis_id IS NULL THEN 'FAILED' ELSE 'COMPLETED' END; END IF;
 IF j.expires_at<=t OR (j.grant_id IS NOT NULL AND g.valid_until<=t) OR (j.dispatch_until IS NOT NULL AND j.dispatch_until<=t) THEN RETURN 'EXPIRED'; END IF;
 IF j.dispatch_id IS NOT NULL THEN RETURN 'RUNNING'; END IF;
 IF j.grant_id IS NOT NULL THEN RETURN 'APPROVED'; END IF;
 RETURN 'AWAITING_APPROVAL';
END $body$;
REVOKE ALL ON FUNCTION public.source_ai_job_status(public.source_ai_jobs) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.request_source_ai_job(p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,p_request uuid,
 p_provider text,p_model text,p_consent text,p_result_consent text,p_token_until timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE deadline timestamptz; c public.content_snapshots%ROWTYPE; j public.source_ai_jobs%ROWTYPE; t timestamptz; is_new boolean:=false;
BEGIN
 IF session_user<>'collection_api_runtime' THEN RAISE EXCEPTION 'AI request denied' USING ERRCODE='42501'; END IF;
 IF p_snapshot IS NULL OR p_request IS NULL OR p_provider IS DISTINCT FROM 'local-openai' OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
 OR p_consent IS DISTINCT FROM 'EXPLICIT_AI_ANALYSIS_PERMISSION' OR p_result_consent IS DISTINCT FROM 'EXPLICIT_AI_RESULT_STORAGE_PERMISSION' THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_token_until);
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1);
 IF NOT FOUND OR c.coverage<>'PARTIAL' OR c.article_text IS NULL THEN RETURN NULL; END IF;
 t:=clock_timestamp();deadline:=LEAST(deadline,c.retention_until);
 IF deadline<=t THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE owner_id=p_owner AND request_id=p_request FOR SHARE;
 IF FOUND THEN
  IF ROW(j.session_id,j.bookmark_id,j.snapshot_id,j.provider_key,j.model_key,j.consent,j.result_consent)
   IS DISTINCT FROM ROW(p_session,p_bookmark,p_snapshot,p_provider,p_model,p_consent,p_result_consent) OR j.expires_at<=t THEN RETURN NULL; END IF;
 ELSE
  IF NOT pg_try_advisory_xact_lock(245819,410) THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.source_ai_jobs WHERE owner_id=p_owner)>=100
   OR (SELECT count(*) FROM public.source_ai_jobs)>=10000
   OR (SELECT count(*) FROM public.source_ai_jobs WHERE owner_id=p_owner AND expires_at>t AND finished_at IS NULL)>=4 THEN RETURN NULL; END IF;
  INSERT INTO public.source_ai_jobs(owner_id,session_id,bookmark_id,snapshot_id,request_id,provider_key,model_key,consent,result_consent,created_at,expires_at)
  VALUES(p_owner,p_session,p_bookmark,p_snapshot,p_request,p_provider,p_model,p_consent,p_result_consent,t,LEAST(deadline,t+interval '5 minutes')) RETURNING * INTO j;
  is_new:=true;
 END IF;
 RETURN jsonb_build_object('releaseUntil',LEAST(deadline,j.expires_at),'data',jsonb_build_object('jobId',j.id,'snapshotId',j.snapshot_id,'bookmarkId',j.bookmark_id,
 'provider',j.provider_key,'model',j.model_key,'status',public.source_ai_job_status(j),'createdAt',j.created_at,'expiresAt',j.expires_at,'created',is_new));
END $body$;
CREATE OR REPLACE FUNCTION public.get_source_ai_job(p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,p_job uuid,p_token_until timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE deadline timestamptz; c public.content_snapshots%ROWTYPE; j public.source_ai_jobs%ROWTYPE;
BEGIN
 IF session_user<>'collection_api_runtime' THEN RAISE EXCEPTION 'AI job query denied' USING ERRCODE='42501'; END IF;
 IF p_snapshot IS NULL OR p_job IS NULL THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_token_until);
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1);
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE id=p_job AND owner_id=p_owner AND session_id=p_session AND bookmark_id=p_bookmark AND snapshot_id=p_snapshot FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 deadline:=LEAST(deadline,c.retention_until);
 IF deadline<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('releaseUntil',deadline,'data',jsonb_build_object('jobId',j.id,'snapshotId',j.snapshot_id,'bookmarkId',j.bookmark_id,
 'provider',j.provider_key,'model',j.model_key,'status',public.source_ai_job_status(j),'createdAt',j.created_at,'expiresAt',j.expires_at));
END $body$;
-- Restricted metadata inbox for a trusted reviewer; no source content or credentials.
CREATE OR REPLACE FUNCTION public.list_source_ai_pending(p_limit integer)
RETURNS TABLE(job_id uuid,owner_id uuid,session_id uuid,bookmark_id uuid,snapshot_id uuid,provider_key text,model_key text,created_at timestamptz,expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF session_user<>'source_ai_operator' THEN RAISE EXCEPTION 'AI review denied' USING ERRCODE='42501'; END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RETURN; END IF;
 RETURN QUERY SELECT j.id,j.owner_id,j.session_id,j.bookmark_id,j.snapshot_id,j.provider_key,j.model_key,j.created_at,j.expires_at
 FROM public.source_ai_jobs j WHERE j.grant_id IS NULL AND j.expires_at>clock_timestamp()
 ORDER BY j.created_at,j.id LIMIT p_limit;
END $body$;
REVOKE ALL ON FUNCTION public.list_source_ai_pending(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_source_ai_pending(integer) TO source_ai_operator;
-- Operator must independently validate the evidence before invoking this function.
CREATE OR REPLACE FUNCTION public.approve_source_ai_job(p_owner uuid,p_job uuid,p_reference text,p_result_until timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_ai_jobs%ROWTYPE; new_grant uuid; outcome text;
BEGIN
 IF session_user<>'source_ai_operator' THEN RAISE EXCEPTION 'AI approval denied' USING ERRCODE='42501'; END IF;
 IF p_result_until IS NULL OR NOT isfinite(p_result_until) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE id=p_job AND owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR j.grant_id IS NOT NULL OR j.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
 new_grant:=gen_random_uuid();
 outcome:=public.issue_source_ai_grant(new_grant,j.owner_id,j.session_id,j.bookmark_id,j.snapshot_id,j.provider_key,j.model_key,p_reference,j.consent,j.expires_at,p_result_until);
 IF outcome IS DISTINCT FROM 'CREATED' THEN RETURN NULL; END IF;
 UPDATE public.source_ai_jobs SET grant_id=new_grant WHERE id=j.id;
 RETURN 'APPROVED';
END $body$;
-- A single dispatch per job; no body or provider endpoint is returned.
CREATE OR REPLACE FUNCTION public.reserve_source_ai_job(p_provider text,p_model text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_ai_jobs%ROWTYPE; g public.source_ai_grants%ROWTYPE; c public.content_snapshots%ROWTYPE; deadline timestamptz; t timestamptz;
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI dispatch denied' USING ERRCODE='42501'; END IF;
 SELECT q.* INTO j FROM public.source_ai_jobs q JOIN public.source_ai_grants a ON a.id=q.grant_id
 WHERE q.provider_key=p_provider AND q.model_key=p_model AND q.dispatch_id IS NULL AND q.expires_at>clock_timestamp()
 AND a.revoked_at IS NULL AND a.claimed_at IS NULL AND a.valid_until>clock_timestamp() AND a.result_valid_until>clock_timestamp()
 ORDER BY q.created_at,q.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(j.owner_id,j.session_id,j.bookmark_id,j.expires_at);
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(j.owner_id,j.bookmark_id,j.snapshot_id,NULL,NULL,1);
 IF NOT FOUND OR c.coverage<>'PARTIAL' THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE id=j.id AND dispatch_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO g FROM public.source_ai_grants WHERE id=j.grant_id AND claimed_at IS NULL AND revoked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 t:=clock_timestamp();deadline:=LEAST(deadline,j.expires_at,g.valid_until,g.result_valid_until,c.retention_until,t+interval '45 seconds');
 IF deadline<=t OR NOT pg_try_advisory_xact_lock(245819,411) THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM public.source_ai_jobs WHERE dispatch_until>t AND finished_at IS NULL)>=4
 OR EXISTS(SELECT 1 FROM public.source_ai_jobs WHERE owner_id=j.owner_id AND dispatch_until>t AND finished_at IS NULL) THEN RETURN NULL; END IF;
 UPDATE public.source_ai_jobs SET dispatch_id=gen_random_uuid(),dispatch_until=deadline WHERE id=j.id RETURNING * INTO j;
 RETURN jsonb_build_object('jobId',j.id,'dispatchId',j.dispatch_id,'grantId',j.grant_id,'ownerId',j.owner_id,'sessionId',j.session_id,
 'bookmarkId',j.bookmark_id,'snapshotId',j.snapshot_id,'releaseUntil',deadline);
END $body$;
-- Bind release of article text to the specific dispatch, not merely the grant.
CREATE OR REPLACE FUNCTION public.source_ai_job_step(p_grant uuid,p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,
 p_provider text,p_model text,p_lease uuid,p_action text,p_dispatch uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_ai_jobs%ROWTYPE; receipt jsonb;
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI job step denied' USING ERRCODE='42501'; END IF;
 IF p_action IS NULL OR p_action NOT IN ('CLAIM','CHECK') THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE grant_id=p_grant AND owner_id=p_owner AND session_id=p_session AND bookmark_id=p_bookmark
 AND snapshot_id=p_snapshot AND provider_key=p_provider AND model_key=p_model AND dispatch_id=p_dispatch AND finished_at IS NULL
 AND dispatch_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 receipt:=public.source_ai_step(p_grant,p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_lease,p_action);
 IF receipt IS NULL OR j.dispatch_until<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN receipt||jsonb_build_object('releaseUntil',LEAST(j.dispatch_until,(receipt->>'releaseUntil')::timestamptz));
END $body$;
REVOKE ALL ON FUNCTION public.source_ai_job_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.source_ai_job_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,uuid) TO source_ai_worker;
CREATE OR REPLACE FUNCTION public.store_source_ai_job_result(p_grant uuid,p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,
 p_provider text,p_model text,p_lease uuid,p_result jsonb,p_dispatch uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_ai_jobs%ROWTYPE; receipt jsonb;
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI job storage denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.source_ai_jobs WHERE grant_id=p_grant AND owner_id=p_owner AND session_id=p_session AND bookmark_id=p_bookmark
 AND snapshot_id=p_snapshot AND provider_key=p_provider AND model_key=p_model AND dispatch_id=p_dispatch AND finished_at IS NULL
 AND dispatch_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 receipt:=public.store_source_ai_result(p_grant,p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_lease,p_result);
 IF receipt IS NULL THEN RETURN NULL; END IF;
 UPDATE public.source_ai_jobs SET finished_at=clock_timestamp(),analysis_id=(receipt->>'analysisId')::uuid WHERE id=j.id AND dispatch_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'AI job fence expired' USING ERRCODE='40001'; END IF;
 RETURN receipt||jsonb_build_object('releaseUntil',LEAST(j.dispatch_until,(receipt->>'releaseUntil')::timestamptz));
END $body$;
CREATE OR REPLACE FUNCTION public.fail_source_ai_job(p_job uuid,p_dispatch uuid,p_owner uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI job failure denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN false; END IF;
 UPDATE public.source_ai_jobs SET finished_at=clock_timestamp() WHERE id=p_job AND owner_id=p_owner AND dispatch_id=p_dispatch
 AND finished_at IS NULL AND dispatch_until>clock_timestamp();
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION public.request_source_ai_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz),public.get_source_ai_job(uuid,uuid,uuid,uuid,uuid,timestamptz),public.approve_source_ai_job(uuid,uuid,text,timestamptz),public.reserve_source_ai_job(text,text),public.store_source_ai_job_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb,uuid),public.fail_source_ai_job(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_source_ai_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz),public.get_source_ai_job(uuid,uuid,uuid,uuid,uuid,timestamptz) TO collection_api_runtime;
GRANT EXECUTE ON FUNCTION public.approve_source_ai_job(uuid,uuid,text,timestamptz) TO source_ai_operator;
GRANT EXECUTE ON FUNCTION public.reserve_source_ai_job(text,text),public.store_source_ai_job_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb,uuid),public.fail_source_ai_job(uuid,uuid,uuid) TO source_ai_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','source_ai_operator','source_ai_worker','source_fetch_worker','source_review_worker','source_rights_operator','snapshot_maintenance')
 AND (has_table_privilege(r.oid,'public.source_ai_jobs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,'public.source_ai_jobs','SELECT,INSERT,UPDATE,REFERENCES')
 OR has_function_privilege(r.oid,'public.source_ai_job_status(public.source_ai_jobs)','EXECUTE')
 OR (r.rolname<>'collection_api_runtime' AND (has_function_privilege(r.oid,'public.request_source_ai_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz)','EXECUTE') OR has_function_privilege(r.oid,'public.get_source_ai_job(uuid,uuid,uuid,uuid,uuid,timestamptz)','EXECUTE')))
 OR (r.rolname<>'source_ai_operator' AND has_function_privilege(r.oid,'public.approve_source_ai_job(uuid,uuid,text,timestamptz)','EXECUTE'))
 OR (r.rolname<>'source_ai_operator' AND has_function_privilege(r.oid,'public.list_source_ai_pending(integer)','EXECUTE'))
 OR (r.rolname<>'source_ai_worker' AND (has_function_privilege(r.oid,'public.reserve_source_ai_job(text,text)','EXECUTE') OR has_function_privilege(r.oid,'public.source_ai_job_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,uuid)','EXECUTE') OR has_function_privilege(r.oid,'public.store_source_ai_job_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb,uuid)','EXECUTE') OR has_function_privilege(r.oid,'public.fail_source_ai_job(uuid,uuid,uuid)','EXECUTE')))))
 THEN RAISE EXCEPTION 'unexpected AI job privileges'; END IF;
END $verify$;
COMMIT;
