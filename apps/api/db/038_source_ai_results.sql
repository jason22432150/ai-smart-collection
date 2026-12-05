-- SOURCE-04g: one-use analysis permission does not imply durable result storage.
BEGIN;
ALTER TABLE public.source_ai_grants ADD COLUMN IF NOT EXISTS result_valid_until timestamptz;
ALTER TABLE public.source_ai_grants DROP CONSTRAINT IF EXISTS source_ai_result_grant_window;
ALTER TABLE public.source_ai_grants ADD CONSTRAINT source_ai_result_grant_window CHECK (
 result_valid_until IS NULL OR (isfinite(result_valid_until) AND result_valid_until>issued_at AND result_valid_until<=issued_at+interval '30 days'));
CREATE TABLE IF NOT EXISTS public.source_ai_results (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 grant_id uuid NOT NULL UNIQUE REFERENCES public.source_ai_grants(id) ON DELETE CASCADE,
 snapshot_id uuid NOT NULL REFERENCES public.content_snapshots(id) ON DELETE CASCADE,
 provider_key text NOT NULL CHECK(provider_key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
 model_key text NOT NULL CHECK(model_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
 prompt_version integer NOT NULL CHECK(prompt_version=1),
 result_sha256 text NOT NULL CHECK(result_sha256 ~ '^[a-f0-9]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object' AND octet_length(result::text)<=65536),
 created_at timestamptz NOT NULL,
 retention_until timestamptz NOT NULL,
 CHECK(isfinite(created_at) AND isfinite(retention_until) AND retention_until>created_at AND retention_until<=created_at+interval '30 days'),
 UNIQUE(snapshot_id,provider_key,model_key,prompt_version,result_sha256)
);
CREATE INDEX IF NOT EXISTS idx_source_ai_result_snapshot_time ON public.source_ai_results(snapshot_id,created_at DESC,id);
-- Strictly validate payload again in SQL, including exact evidence in source.
CREATE OR REPLACE FUNCTION public.source_ai_result_valid(v jsonb,body text)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE p jsonb; tag jsonb; seen text[]:=ARRAY[]::text[]; value text;
BEGIN
 IF v IS NULL OR body IS NULL OR jsonb_typeof(v)<>'object' OR octet_length(v::text)>65536 THEN RETURN false; END IF;
 IF NOT (v ?& ARRAY['summary','keyPoints','category','tags']) OR (SELECT count(*) FROM jsonb_object_keys(v))<>4
 OR jsonb_typeof(v->'summary')<>'string' OR char_length(v->>'summary') NOT BETWEEN 1 AND 1200 OR btrim(v->>'summary')=''
 OR jsonb_typeof(v->'category')<>'string' OR v->>'category' NOT IN ('TECHNOLOGY','SCIENCE','BUSINESS','HEALTH','EDUCATION','CULTURE','LIFESTYLE','OTHER')
 OR jsonb_typeof(v->'keyPoints')<>'array' OR jsonb_typeof(v->'tags')<>'array' THEN RETURN false; END IF;
 IF jsonb_array_length(v->'keyPoints') NOT BETWEEN 1 AND 5 OR jsonb_array_length(v->'tags')>8 THEN RETURN false; END IF;
 FOR p IN SELECT * FROM jsonb_array_elements(v->'keyPoints') LOOP
  IF jsonb_typeof(p)<>'object' THEN RETURN false; END IF;
  IF NOT (p ?& ARRAY['text','evidence']) OR (SELECT count(*) FROM jsonb_object_keys(p))<>2
  OR jsonb_typeof(p->'text')<>'string' OR jsonb_typeof(p->'evidence')<>'string'
  OR char_length(p->>'text') NOT BETWEEN 1 AND 300 OR btrim(p->>'text')=''
  OR char_length(p->>'evidence') NOT BETWEEN 1 AND 500 OR btrim(p->>'evidence')=''
  OR strpos(body,p->>'evidence')=0 THEN RETURN false; END IF;
 END LOOP;
 FOR tag IN SELECT * FROM jsonb_array_elements(v->'tags') LOOP
  IF jsonb_typeof(tag)<>'string' THEN RETURN false; END IF;
  value:=tag#>>'{}';
  IF char_length(value) NOT BETWEEN 1 AND 40 OR value<>btrim(value) OR btrim(value)='' OR lower(value)=ANY(seen) THEN RETURN false; END IF;
  seen:=array_append(seen,lower(value));
 END LOOP;
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION public.source_ai_result_valid(jsonb,text) FROM PUBLIC;
-- Worker completion and durable result insertion are a single transaction.
CREATE OR REPLACE FUNCTION public.store_source_ai_result(p_grant uuid,p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,p_provider text,p_model text,p_lease uuid,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE checked jsonb; g public.source_ai_grants%ROWTYPE; c public.content_snapshots%ROWTYPE;
 old_result public.source_ai_results%ROWTYPE; hash text; t timestamptz; retention timestamptz; found_id uuid; disposition text;
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI result denied' USING ERRCODE='42501'; END IF;
 checked:=public.source_ai_step(p_grant,p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_lease,'CHECK');
 IF checked IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO STRICT g FROM public.source_ai_grants WHERE id=p_grant;
 SELECT * INTO STRICT c FROM public.content_snapshots WHERE id=p_snapshot;
 t:=clock_timestamp();
 IF g.result_valid_until IS NULL OR g.result_valid_until<=t OR NOT public.source_ai_result_valid(p_result,c.article_text) THEN RETURN NULL; END IF;
 retention:=LEAST(g.result_valid_until,c.retention_until,t+interval '30 days');
 hash:=encode(sha256(convert_to(p_result::text,'UTF8')),'hex');
 SELECT * INTO old_result FROM public.source_ai_results r WHERE r.snapshot_id=p_snapshot AND r.provider_key=p_provider
 AND r.model_key=p_model AND r.prompt_version=1 AND r.result_sha256=hash FOR UPDATE;
 IF FOUND THEN
  -- Never extend old retention or resurrect an expired/revoked result.
  IF old_result.result IS DISTINCT FROM p_result OR old_result.retention_until<=t OR old_result.retention_until>retention
  OR NOT EXISTS(SELECT 1 FROM public.source_ai_grants a WHERE a.id=old_result.grant_id AND a.revoked_at IS NULL
   AND a.completed_at IS NOT NULL AND a.result_valid_until>=old_result.retention_until FOR SHARE) THEN RETURN NULL; END IF;
  found_id:=old_result.id;disposition:='UNCHANGED';
  retention:=old_result.retention_until;
 ELSE
  IF (SELECT count(*) FROM public.source_ai_results r WHERE r.snapshot_id=p_snapshot)>=20 THEN RETURN NULL; END IF;
  INSERT INTO public.source_ai_results(grant_id,snapshot_id,provider_key,model_key,prompt_version,result_sha256,result,created_at,retention_until)
  VALUES(p_grant,p_snapshot,p_provider,p_model,1,hash,p_result,t,retention) RETURNING id INTO found_id;
  disposition:='CREATED';
 END IF;
 checked:=public.source_ai_step(p_grant,p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_lease,'COMPLETE');
 IF checked IS NULL OR retention<=clock_timestamp() THEN RAISE EXCEPTION 'AI result fence expired' USING ERRCODE='40001'; END IF;
 RETURN checked||jsonb_build_object('analysisId',found_id,'outcome',disposition,
 'releaseUntil',LEAST((checked->>'releaseUntil')::timestamptz,retention));
END $body$;
REVOKE ALL ON FUNCTION public.store_source_ai_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.store_source_ai_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb) TO source_ai_worker;
-- API reads only the latest bounded page for one exact visible snapshot.
CREATE OR REPLACE FUNCTION public.query_source_ai_results(p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,p_token_until timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE deadline timestamptz; c public.content_snapshots%ROWTYPE; a record; items jsonb:='[]'::jsonb;
BEGIN
 IF session_user<>'collection_api_runtime' THEN RAISE EXCEPTION 'AI query denied' USING ERRCODE='42501'; END IF;
 IF p_snapshot IS NULL THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_token_until);
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1);
 IF NOT FOUND THEN RETURN NULL; END IF;
 deadline:=LEAST(deadline,c.retention_until);
 FOR a IN SELECT r.* FROM public.source_ai_results r JOIN public.source_ai_grants g ON g.id=r.grant_id
 WHERE r.snapshot_id=c.id AND g.snapshot_id=c.id AND g.owner_id=p_owner AND g.bookmark_id=p_bookmark
 AND g.provider_key=r.provider_key AND g.model_key=r.model_key AND g.completed_at IS NOT NULL AND g.revoked_at IS NULL
 AND g.result_valid_until>=r.retention_until AND r.retention_until>clock_timestamp()
 ORDER BY r.created_at DESC,r.id DESC LIMIT 20 FOR SHARE OF r,g
 LOOP
  deadline:=LEAST(deadline,a.retention_until);
  items:=items||jsonb_build_array(jsonb_build_object('analysisId',a.id,'provider',a.provider_key,'model',a.model_key,'promptVersion',a.prompt_version,
  'createdAt',a.created_at,'retentionUntil',a.retention_until,'analysisTrust','UNVERIFIED_AI_OUTPUT','coverage','PARTIAL','result',a.result));
 END LOOP;
 IF deadline<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('releaseUntil',deadline,'data',jsonb_build_object('snapshotId',p_snapshot,'bookmarkId',p_bookmark,
 'data',items,'accessScope','PRIVATE','sharingAuthorized',false));
END $body$;
REVOKE ALL ON FUNCTION public.query_source_ai_results(uuid,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.query_source_ai_results(uuid,uuid,uuid,uuid,timestamptz) TO collection_api_runtime;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','source_ai_worker','source_fetch_worker','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND (has_table_privilege(r.oid,'public.source_ai_results','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,'public.source_ai_results','SELECT,INSERT,UPDATE,REFERENCES')
 OR has_function_privilege(r.oid,'public.source_ai_result_valid(jsonb,text)','EXECUTE')
 OR (r.rolname<>'source_ai_worker' AND has_function_privilege(r.oid,'public.store_source_ai_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb)','EXECUTE'))
 OR (r.rolname<>'collection_api_runtime' AND has_function_privilege(r.oid,'public.query_source_ai_results(uuid,uuid,uuid,uuid,timestamptz)','EXECUTE'))))
 THEN RAISE EXCEPTION 'unexpected AI result privileges'; END IF;
END $verify$;
-- Trusted operator boundary; no login provisioned and no HTTP grant issuance.
DO $operator$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_ai_operator') THEN
 CREATE ROLE source_ai_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='source_ai_operator';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE') OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND
 (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unsafe AI operator role'; END IF;
END $operator$;
GRANT USAGE ON SCHEMA public TO source_ai_operator;
CREATE OR REPLACE FUNCTION public.issue_source_ai_grant(p_grant uuid,p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,
 p_provider text,p_model text,p_reference text,p_consent text,p_until timestamptz,p_result_until timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE c public.content_snapshots%ROWTYPE; g public.source_ai_grants%ROWTYPE; t timestamptz; deadline timestamptz;
BEGIN
 IF session_user<>'source_ai_operator' THEN RAISE EXCEPTION 'AI issuance denied' USING ERRCODE='42501'; END IF;
 IF p_grant IS NULL OR p_snapshot IS NULL OR p_provider IS NULL OR p_provider !~ '^[a-z0-9][a-z0-9._-]{0,63}$'
 OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
 OR p_reference IS NULL OR p_reference !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
 OR p_consent IS DISTINCT FROM 'EXPLICIT_AI_ANALYSIS_PERMISSION' OR p_until IS NULL OR NOT isfinite(p_until)
 OR (p_result_until IS NOT NULL AND NOT isfinite(p_result_until)) THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_until);
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1);
 IF NOT FOUND OR c.coverage<>'PARTIAL' THEN RETURN NULL; END IF;
 t:=clock_timestamp();
 IF p_until<=t OR p_until>t+interval '5 minutes' OR p_until>LEAST(deadline,c.retention_until)
 OR (p_result_until IS NOT NULL AND (p_result_until<=t OR p_result_until>LEAST(c.retention_until,t+interval '30 days')))
 THEN RETURN NULL; END IF;
 SELECT * INTO g FROM public.source_ai_grants WHERE id=p_grant FOR SHARE;
 IF FOUND THEN
  IF g.revoked_at IS NULL AND g.claimed_at IS NULL AND g.valid_until>t AND
  ROW(g.owner_id,g.session_id,g.bookmark_id,g.snapshot_id,g.provider_key,g.model_key,g.evidence_reference,g.consent,g.valid_until,g.result_valid_until)
  IS NOT DISTINCT FROM ROW(p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_reference,p_consent,p_until,p_result_until)
  THEN RETURN 'UNCHANGED'; END IF;
  RETURN NULL;
 END IF;
 IF NOT pg_try_advisory_xact_lock(245819,409) THEN RETURN NULL; END IF;
 -- Retain consumed and expired grant IDs until snapshot/session/account deletion; never recycle them.
 IF (SELECT count(*) FROM public.source_ai_grants WHERE owner_id=p_owner)>=100
 OR (SELECT count(*) FROM public.source_ai_grants)>=10000 THEN RETURN NULL; END IF;
 INSERT INTO public.source_ai_grants(id,owner_id,session_id,bookmark_id,snapshot_id,provider_key,model_key,evidence_reference,consent,issued_at,valid_until,result_valid_until)
 VALUES(p_grant,p_owner,p_session,p_bookmark,p_snapshot,p_provider,p_model,p_reference,p_consent,t,p_until,p_result_until)
 ON CONFLICT(id) DO NOTHING;
 IF FOUND THEN RETURN 'CREATED'; END IF;
 RETURN NULL;
END $body$;
CREATE OR REPLACE FUNCTION public.revoke_source_ai_grant(p_owner uuid,p_grant uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF session_user<>'source_ai_operator' THEN RAISE EXCEPTION 'AI revocation denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN false; END IF;
 UPDATE public.source_ai_grants SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE id=p_grant AND owner_id=p_owner;
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION public.issue_source_ai_grant(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz,timestamptz),public.revoke_source_ai_grant(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_source_ai_grant(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz,timestamptz),public.revoke_source_ai_grant(uuid,uuid) TO source_ai_operator;
DO $operator_acl$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','source_ai_worker','source_fetch_worker','source_review_worker','snapshot_maintenance','source_rights_operator')
 AND (has_function_privilege(r.oid,'public.issue_source_ai_grant(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz,timestamptz)','EXECUTE')
 OR has_function_privilege(r.oid,'public.revoke_source_ai_grant(uuid,uuid)','EXECUTE')))
 OR has_function_privilege('source_ai_operator','public.source_ai_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text)','EXECUTE')
 OR has_function_privilege('source_ai_operator','public.store_source_ai_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb)','EXECUTE')
 OR has_function_privilege('source_ai_operator','public.query_source_ai_results(uuid,uuid,uuid,uuid,timestamptz)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected AI operator privileges'; END IF;
END $operator_acl$;
COMMIT;
