-- SOURCE-04c: private bearer API queries, never grant direct snapshot or job tables.
BEGIN;
CREATE OR REPLACE FUNCTION public.source_query_authority(p_owner uuid,p_session uuid,p_bookmark uuid,p_token_until timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE session_until timestamptz;
BEGIN
 IF p_owner IS NULL OR p_session IS NULL OR p_bookmark IS NULL OR p_token_until IS NULL
 OR NOT isfinite(p_token_until) OR p_token_until<=clock_timestamp() THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.auth_users WHERE id=p_owner FOR UPDATE) THEN RETURN NULL; END IF;
 SELECT s.expires_at INTO session_until
 FROM public.bookmarks b JOIN public.auth_users u ON u.id=b.owner_id JOIN public.auth_sessions s ON s.user_id=u.id
 WHERE b.id=p_bookmark AND b.owner_id=p_owner AND s.id=p_session
 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL)
 AND u.status='ACTIVE' AND u.admission_status='APPROVED'
 AND EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE'))
 AND NOT EXISTS(SELECT 1 FROM public.auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL'
 AND (u.email_verified_at IS NULL OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text))
 FOR UPDATE OF s,b;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NULL FOR SHARE)
 THEN RETURN NULL; END IF;
 RETURN LEAST(session_until,p_token_until);
END $body$;
REVOKE ALL ON FUNCTION public.source_query_authority(uuid,uuid,uuid,timestamptz) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.get_source_task(p_owner uuid,p_session uuid,p_bookmark uuid,p_job uuid,p_token_until timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE deadline timestamptz; j public.source_capture_jobs%ROWTYPE;
BEGIN
 IF session_user<>'collection_api_runtime' THEN RAISE EXCEPTION 'source query denied' USING ERRCODE='42501'; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_token_until);
 IF deadline IS NULL OR deadline<=clock_timestamp() THEN RETURN NULL; END IF;
 SELECT q.* INTO j FROM public.source_capture_jobs q JOIN public.bookmarks b ON b.id=q.bookmark_id
 WHERE q.id=p_job AND q.owner_id=p_owner AND q.bookmark_id=p_bookmark AND q.session_id=p_session
 AND q.expires_at>clock_timestamp() AND q.source_url_sha256=encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex') FOR SHARE OF q;
 IF NOT FOUND OR LEAST(deadline,j.expires_at)<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('releaseUntil',LEAST(deadline,j.expires_at),'data',jsonb_build_object(
 'jobId',j.id,'bookmarkId',j.bookmark_id,'operation',j.operation,
 'status',CASE WHEN j.status IN ('FETCH_LEASE','POLICY_REVIEW') AND j.lease_until<=clock_timestamp() THEN 'CANCELLED' ELSE j.status END,
 'attemptCount',j.attempt_count,'nextAttemptAt',j.next_attempt_at,'resultCode',j.result_code,
 'createdAt',j.created_at,'expiresAt',j.expires_at,'networkEnabled',false));
END $body$;
-- Join only snapshots whose exact independently issued storage evidence is live.
-- Private helper is inaccessible to API callers.
CREATE OR REPLACE FUNCTION public.source_visible_snapshots(p_owner uuid,p_bookmark uuid,p_snapshot uuid,p_after_time timestamptz,p_after uuid,p_limit integer)
RETURNS SETOF public.content_snapshots LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $body$
 SELECT c.* FROM public.content_snapshots c
 JOIN public.bookmarks b ON b.id=c.bookmark_id AND b.owner_id=c.owner_id AND b.canonical_url=c.canonical_url
 JOIN public.source_storage_rights r ON r.owner_id=c.owner_id
 AND r.canonical_url_sha256=encode(sha256(convert_to(c.canonical_url,'UTF8')),'hex')
 AND r.raw_content_sha256=c.raw_content_sha256 AND r.final_url_sha256=c.final_url_sha256
 AND r.rights_basis=c.rights_basis AND r.rights_reference=c.rights_reference
 WHERE c.owner_id=p_owner AND c.bookmark_id=p_bookmark AND c.access_scope='PRIVATE' AND c.rights_status='STORAGE_APPROVED'
 AND c.retention_until>clock_timestamp() AND r.revoked_at IS NULL AND r.issued_at<=c.captured_at
 AND r.valid_until>=c.retention_until AND r.valid_until>clock_timestamp()
 AND (p_snapshot IS NULL OR c.id=p_snapshot)
 AND (p_after_time IS NULL OR (c.captured_at,c.id)<(p_after_time,p_after))
 ORDER BY c.captured_at DESC,c.id DESC LIMIT p_limit FOR SHARE OF c,r
$body$;
REVOKE ALL ON FUNCTION public.source_visible_snapshots(uuid,uuid,uuid,timestamptz,uuid,integer) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.query_source_snapshots(p_owner uuid,p_session uuid,p_bookmark uuid,p_token_until timestamptz,p_snapshot uuid,p_after uuid,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE deadline timestamptz; c public.content_snapshots%ROWTYPE; anchor_time timestamptz; items jsonb:='[]'::jsonb; cursor_id uuid; more boolean:=false; n integer:=0;
BEGIN
 IF session_user<>'collection_api_runtime' THEN RAISE EXCEPTION 'source query denied' USING ERRCODE='42501'; END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_snapshot IS NOT NULL AND p_after IS NOT NULL) THEN RETURN NULL; END IF;
 deadline:=public.source_query_authority(p_owner,p_session,p_bookmark,p_token_until);
 IF deadline IS NULL OR deadline<=clock_timestamp() THEN RETURN NULL; END IF;
 IF p_snapshot IS NOT NULL THEN
  SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_snapshot,NULL,NULL,1) v;
  IF NOT FOUND THEN RETURN NULL; END IF;
  deadline:=LEAST(deadline,c.retention_until);
  IF deadline<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('releaseUntil',deadline,'data',jsonb_build_object(
  'snapshotId',c.id,'bookmarkId',c.bookmark_id,'captureMethod',c.capture_method,'parserVersion',c.parser_version,
  'capturedAt',c.captured_at,'retentionUntil',c.retention_until,'coverage',c.coverage,'contentTrust',c.content_trust,
  'metadata',jsonb_build_object('title',c.title,'description',c.description,'author',c.author,'publishedAt',c.source_published_at),
  'articleText',c.article_text,'truncated',c.truncated,'accessScope','PRIVATE','aiProcessingAuthorized',false,'sharingAuthorized',false));
 END IF;
 IF p_after IS NOT NULL THEN
  SELECT * INTO c FROM public.source_visible_snapshots(p_owner,p_bookmark,p_after,NULL,NULL,1) v;
  IF NOT FOUND THEN RETURN NULL; END IF;
  anchor_time:=c.captured_at;deadline:=LEAST(deadline,c.retention_until);
 END IF;
 FOR c IN SELECT * FROM public.source_visible_snapshots(p_owner,p_bookmark,NULL,anchor_time,p_after,p_limit+1) v
 ORDER BY v.captured_at DESC,v.id DESC
 LOOP
  deadline:=LEAST(deadline,c.retention_until);
  IF n=p_limit THEN more:=true;EXIT; END IF;
  items:=items||jsonb_build_array(jsonb_build_object('snapshotId',c.id,'captureMethod',c.capture_method,
   'parserVersion',c.parser_version,'capturedAt',c.captured_at,'retentionUntil',c.retention_until,
   'coverage',c.coverage,'contentTrust',c.content_trust,'truncated',c.truncated));
  cursor_id:=c.id;n:=n+1;
 END LOOP;
 IF deadline<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('releaseUntil',deadline,'data',jsonb_build_object('bookmarkId',p_bookmark,'data',items,
 'nextCursor',CASE WHEN more THEN cursor_id ELSE NULL END,'accessScope','PRIVATE','sharingAuthorized',false,'aiProcessingAuthorized',false));
END $body$;
REVOKE ALL ON FUNCTION public.get_source_task(uuid,uuid,uuid,uuid,timestamptz),public.query_source_snapshots(uuid,uuid,uuid,timestamptz,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_source_task(uuid,uuid,uuid,uuid,timestamptz),public.query_source_snapshots(uuid,uuid,uuid,timestamptz,uuid,uuid,integer) TO collection_api_runtime;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('source_fetch_worker','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND (has_function_privilege(r.oid,'public.get_source_task(uuid,uuid,uuid,uuid,timestamptz)','EXECUTE')
 OR has_function_privilege(r.oid,'public.query_source_snapshots(uuid,uuid,uuid,timestamptz,uuid,uuid,integer)','EXECUTE')))
 OR has_function_privilege('collection_api_runtime','public.source_visible_snapshots(uuid,uuid,uuid,timestamptz,uuid,integer)','EXECUTE')
 OR has_function_privilege('collection_api_runtime','public.source_query_authority(uuid,uuid,uuid,timestamptz)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected source query privileges'; END IF;
END $verify$;
COMMIT;
