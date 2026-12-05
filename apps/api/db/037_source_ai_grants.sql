-- SOURCE-04f: storage/read authority is not AI processing authority.
BEGIN;
CREATE TABLE IF NOT EXISTS public.source_ai_grants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES public.auth_users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
 bookmark_id uuid NOT NULL REFERENCES public.bookmarks(id) ON DELETE CASCADE,
 snapshot_id uuid NOT NULL REFERENCES public.content_snapshots(id) ON DELETE CASCADE,
 provider_key text NOT NULL CHECK(provider_key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
 model_key text NOT NULL CHECK(model_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
 evidence_reference text NOT NULL CHECK(evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'),
 consent text NOT NULL CHECK(consent='EXPLICIT_AI_ANALYSIS_PERMISSION'),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 valid_until timestamptz NOT NULL,
 claimed_at timestamptz,
 lease_id uuid,
 lease_until timestamptz,
 completed_at timestamptz,
 revoked_at timestamptz,
 CHECK(isfinite(issued_at) AND isfinite(valid_until) AND valid_until>issued_at AND valid_until<=issued_at+interval '5 minutes'),
 CHECK((claimed_at IS NULL AND lease_id IS NULL AND lease_until IS NULL) OR
 (claimed_at IS NOT NULL AND lease_id IS NOT NULL AND lease_until IS NOT NULL AND claimed_at>=issued_at AND lease_until>claimed_at AND lease_until<=valid_until)),
 CHECK(completed_at IS NULL OR (claimed_at IS NOT NULL AND completed_at>=claimed_at AND completed_at<=lease_until)),
 CHECK(revoked_at IS NULL OR revoked_at>=issued_at)
);
CREATE INDEX IF NOT EXISTS idx_source_ai_grant_expiry ON public.source_ai_grants(valid_until);
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_ai_worker') THEN
 CREATE ROLE source_ai_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='source_ai_worker';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE') THEN RAISE EXCEPTION 'unsafe AI worker role'; END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND
 (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unexpected AI worker table privilege'; END IF;
END $role$;
GRANT USAGE ON SCHEMA public TO source_ai_worker;
-- Only a separately trusted administrator may issue evidence. No issuer API yet.
-- Exact grant ID is never sufficient: verify its actor, snapshot and provider/model.
CREATE OR REPLACE FUNCTION public.source_ai_step(p_grant uuid,p_owner uuid,p_session uuid,p_bookmark uuid,p_snapshot uuid,p_provider text,p_model text,p_lease uuid,p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE g public.source_ai_grants%ROWTYPE; c public.content_snapshots%ROWTYPE; deadline timestamptz; t timestamptz;
BEGIN
 IF session_user<>'source_ai_worker' THEN RAISE EXCEPTION 'AI processing denied' USING ERRCODE='42501'; END IF;
 IF p_grant IS NULL OR p_owner IS NULL OR p_session IS NULL OR p_bookmark IS NULL OR p_snapshot IS NULL
 OR p_provider IS NULL OR p_model IS NULL OR p_action IS NULL OR p_action NOT IN ('CLAIM','CHECK','COMPLETE')
 OR (p_action='CLAIM' AND p_lease IS NOT NULL) OR (p_action<>'CLAIM' AND p_lease IS NULL) THEN RETURN NULL; END IF;
 -- Same owner-first order as source query/rights operations.
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,clock_timestamp()+interval '5 minutes');
 IF deadline IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1);
 IF NOT FOUND OR c.coverage<>'PARTIAL' OR c.article_text IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO g FROM public.source_ai_grants a WHERE a.id=p_grant AND a.owner_id=p_owner
 AND a.session_id=p_session AND a.bookmark_id=p_bookmark AND a.snapshot_id=p_snapshot
 AND a.provider_key=p_provider AND a.model_key=p_model AND a.revoked_at IS NULL AND a.completed_at IS NULL
 FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 t:=clock_timestamp();deadline:=LEAST(deadline,c.retention_until,g.valid_until);
 IF deadline<=t OR g.issued_at>t THEN RETURN NULL; END IF;
 IF p_action='CLAIM' THEN
  IF g.claimed_at IS NOT NULL THEN RETURN NULL; END IF;
  -- Bound concurrent analysis globally and per owner; no reclaim/retry.
  IF NOT pg_try_advisory_xact_lock(245819,408) THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.source_ai_grants a WHERE a.lease_until>t AND a.completed_at IS NULL AND a.revoked_at IS NULL)>=4
  OR EXISTS(SELECT 1 FROM public.source_ai_grants a WHERE a.owner_id=p_owner AND a.lease_until>t AND a.completed_at IS NULL AND a.revoked_at IS NULL)
  THEN RETURN NULL; END IF;
  deadline:=LEAST(deadline,t+interval '45 seconds');
  UPDATE public.source_ai_grants SET claimed_at=t,lease_id=gen_random_uuid(),lease_until=deadline WHERE id=g.id RETURNING * INTO g;
  RETURN jsonb_build_object('leaseId',g.lease_id,'releaseUntil',deadline,'contentTrust','UNTRUSTED_SOURCE','title',c.title,
    'articleText',c.article_text,'truncated',c.truncated);
 END IF;
 IF g.lease_id IS DISTINCT FROM p_lease OR g.lease_until IS NULL OR g.lease_until<=t THEN RETURN NULL; END IF;
 deadline:=LEAST(deadline,g.lease_until);
 IF p_action='COMPLETE' THEN UPDATE public.source_ai_grants SET completed_at=t WHERE id=g.id; END IF;
 RETURN jsonb_build_object('leaseId',g.lease_id,'releaseUntil',deadline);
END $body$;
REVOKE ALL ON FUNCTION public.source_ai_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.source_ai_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text) TO source_ai_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','source_fetch_worker','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND (has_function_privilege(r.oid,'public.source_ai_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text)','EXECUTE')
 OR has_table_privilege(r.oid,'public.source_ai_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,'public.source_ai_grants','SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unexpected AI grant privileges'; END IF;
END $verify$;
COMMIT;
