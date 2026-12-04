-- SOURCE-04b2d2a: restricted evidence administration, not network permission.
BEGIN;
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_rights_operator') THEN
  CREATE ROLE source_rights_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='source_rights_operator';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE')
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
 AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 THEN RAISE EXCEPTION 'unsafe source rights operator role'; END IF;
END $role$;
GRANT USAGE ON SCHEMA public TO source_rights_operator;
CREATE OR REPLACE FUNCTION public.issue_source_read_evidence(
 p_owner uuid,p_canonical text,p_target text,p_operation text,p_basis text,p_reference text,p_until timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE t timestamptz; e public.source_read_evidence%ROWTYPE;
BEGIN
 IF session_user<>'source_rights_operator' OR p_owner IS NULL OR p_canonical IS NULL OR p_target IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$'
 OR p_operation IS NULL OR p_operation NOT IN ('INITIAL_CAPTURE','REFRESH_SOURCE')
 OR p_basis IS NULL OR p_basis NOT IN ('OWNER_AUTHORIZED','LICENSE_PERMITS_TRANSIENT_READ')
 OR p_reference IS NULL OR p_reference !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
 OR p_until IS NULL OR NOT isfinite(p_until)
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RAISE EXCEPTION 'read evidence busy' USING ERRCODE='55P03'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users u WHERE u.id=p_owner AND u.status='ACTIVE' AND u.admission_status='APPROVED' FOR UPDATE)
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users u WHERE u.id=p_owner
 AND EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE'))
 AND NOT EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL'
 AND (u.email_verified_at IS NULL OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text)))
 OR NOT EXISTS(SELECT 1 FROM public.bookmarks b WHERE b.owner_id=p_owner
 AND encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex')=p_canonical FOR SHARE)
 OR NOT EXISTS(SELECT 1 FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NULL FOR SHARE)
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 t:=date_trunc('milliseconds',clock_timestamp());
 IF p_until<=clock_timestamp() OR p_until>t+interval '720 hours' THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 -- Redirect evidence cannot be issued without a live original-source record.
 IF p_target<>p_canonical AND NOT EXISTS(SELECT 1 FROM public.source_read_evidence x
 WHERE x.owner_id=p_owner AND x.canonical_url_sha256=p_canonical AND x.target_url_sha256=p_canonical
 AND x.operation=p_operation AND x.revoked_at IS NULL AND x.issued_at<=t AND x.valid_until>=p_until FOR SHARE)
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
 VALUES(p_owner,p_canonical,p_target,p_operation,p_basis,p_reference,t,p_until)
 ON CONFLICT DO NOTHING;
 IF FOUND THEN RETURN 'ISSUED'; END IF;
 SELECT * INTO e FROM public.source_read_evidence x WHERE x.owner_id=p_owner AND x.canonical_url_sha256=p_canonical
 AND x.target_url_sha256=p_target AND x.operation=p_operation FOR UPDATE;
 IF NOT FOUND OR e.revoked_at IS NOT NULL OR e.valid_until<=clock_timestamp()
 OR e.basis<>p_basis OR e.evidence_reference<>p_reference OR e.valid_until<>p_until
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 RETURN 'UNCHANGED';
END $body$;
CREATE OR REPLACE FUNCTION public.revoke_source_read_evidence(
 p_owner uuid,p_canonical text,p_target text,p_operation text)
RETURNS TABLE(outcome text,cancelled integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE e public.source_read_evidence%ROWTYPE;
BEGIN
 IF session_user<>'source_rights_operator' OR p_owner IS NULL OR p_canonical IS NULL OR p_target IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$'
 OR p_operation IS NULL OR p_operation NOT IN ('INITIAL_CAPTURE','REFRESH_SOURCE')
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RAISE EXCEPTION 'read evidence busy' USING ERRCODE='55P03'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE)
 THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.source_read_evidence x WHERE x.owner_id=p_owner AND x.canonical_url_sha256=p_canonical
 AND x.target_url_sha256=p_target AND x.operation=p_operation FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'read evidence mutation rejected' USING ERRCODE='42501'; END IF;
 -- Revocation is allowed even for suspended accounts and a closed restore guard.
 IF e.revoked_at IS NULL THEN
  UPDATE public.source_read_evidence x SET revoked_at=clock_timestamp()
  WHERE x.owner_id=p_owner AND x.canonical_url_sha256=p_canonical AND x.target_url_sha256=p_target AND x.operation=p_operation;
  outcome:='REVOKED';
 ELSE outcome:='ALREADY_REVOKED'; END IF;
 -- Conservatively cancel all nonterminal intents for this exact source/operation.
 -- A later new intent is inert; evidence checks still deny the revoked target.
 UPDATE public.source_capture_jobs j SET status='CANCELLED',lease_id=NULL,lease_until=NULL,next_attempt_at=NULL,result_code=NULL
 WHERE j.owner_id=p_owner AND j.source_url_sha256=p_canonical AND j.operation=p_operation
 AND j.status IN ('AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','RETRY_WAIT');
 GET DIAGNOSTICS cancelled=ROW_COUNT;
 RETURN NEXT;
END $body$;
REVOKE ALL ON FUNCTION public.issue_source_read_evidence(uuid,text,text,text,text,text,timestamptz),public.revoke_source_read_evidence(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_source_read_evidence(uuid,text,text,text,text,text,timestamptz),public.revoke_source_read_evidence(uuid,text,text,text) TO source_rights_operator;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance','source_review_worker','source_fetch_worker')
 AND (has_function_privilege(r.oid,'public.issue_source_read_evidence(uuid,text,text,text,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege(r.oid,'public.revoke_source_read_evidence(uuid,text,text,text)','EXECUTE')))
 OR has_function_privilege('source_rights_operator','public.check_source_read_evidence(uuid,uuid,text,text,text)','EXECUTE')
 OR has_function_privilege('source_rights_operator','public.claim_source_review()','EXECUTE')
 OR has_function_privilege('source_rights_operator','public.check_source_review(uuid,uuid,boolean)','EXECUTE')
 OR has_function_privilege('source_rights_operator','public.source_review_live(public.source_capture_jobs)','EXECUTE')
 OR has_function_privilege('source_rights_operator','public.enqueue_source_capture_job(uuid,uuid,uuid,uuid,text,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('source_rights_operator','public.run_snapshot_maintenance(text,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected read rights operator privileges'; END IF;
END $verify$;
COMMIT;
