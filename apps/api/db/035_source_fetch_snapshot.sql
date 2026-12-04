-- SOURCE-04b4a: internal trusted broker only; transient read is not storage authority.
BEGIN;
CREATE OR REPLACE FUNCTION public.store_source_fetch_snapshot(
 p_job uuid,p_lease uuid,p_canonical text,p_target text,p_operation text,p_hash text,p_article jsonb)
RETURNS TABLE(snapshot_id uuid,outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j public.source_capture_jobs%ROWTYPE; r public.source_storage_rights%ROWTYPE;
 source text; read_until timestamptz; session_until timestamptz; t timestamptz;
 retention timestamptz; found_id uuid; disposition text; k text;
BEGIN
 IF session_user<>'source_fetch_worker' THEN RAISE EXCEPTION 'snapshot capture denied' USING ERRCODE='42501'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR p_canonical IS NULL OR p_target IS NULL OR p_operation IS NULL OR p_hash IS NULL
 OR p_canonical !~ '^[0-9a-f]{64}$' OR p_target !~ '^[0-9a-f]{64}$' OR p_hash !~ '^[0-9a-f]{64}$'
 OR p_article IS NULL OR jsonb_typeof(p_article)<>'object' OR octet_length(p_article::text)>400000
 THEN RETURN; END IF;
 IF NOT (p_article ?& ARRAY['method','coverage','title','description','author','publishedAt','text','truncated'])
 OR (SELECT count(*) FROM jsonb_object_keys(p_article))<>8
 OR jsonb_typeof(p_article->'truncated')<>'boolean'
 OR jsonb_typeof(p_article->'method')<>'string' OR jsonb_typeof(p_article->'coverage')<>'string'
 THEN RETURN; END IF;
 FOREACH k IN ARRAY ARRAY['title','description','author','publishedAt','text'] LOOP
  IF jsonb_typeof(p_article->k) NOT IN ('string','null') THEN RETURN; END IF;
 END LOOP;
 IF p_article->>'method' NOT IN ('HTML_ARTICLE','HTML_MAIN','PLAIN_TEXT','METADATA_ONLY')
 OR p_article->>'coverage' NOT IN ('PARTIAL','NONE')
 OR COALESCE(char_length(p_article->>'title'),1) NOT BETWEEN 1 AND 512
 OR COALESCE(char_length(p_article->>'description'),1) NOT BETWEEN 1 AND 2048
 OR COALESCE(char_length(p_article->>'author'),1) NOT BETWEEN 1 AND 256
 OR COALESCE(char_length(p_article->>'publishedAt'),10) NOT BETWEEN 10 AND 64
 OR COALESCE(char_length(p_article->>'text'),1) NOT BETWEEN 1 AND 64000
 OR NOT ((p_article->>'coverage'='PARTIAL' AND p_article->>'text' IS NOT NULL AND p_article->>'method'<>'METADATA_ONLY')
 OR (p_article->>'coverage'='NONE' AND p_article->>'text' IS NULL AND p_article->>'method'='METADATA_ONLY'
 AND NOT (p_article->>'truncated')::boolean AND COALESCE(p_article->>'title',p_article->>'description',p_article->>'author',p_article->>'publishedAt') IS NOT NULL))
 THEN RETURN; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,407) THEN RETURN; END IF;
 SELECT * INTO j FROM public.source_capture_jobs q WHERE q.id=p_job AND q.status='FETCH_LEASE'
 AND q.lease_id=p_lease AND q.lease_until>clock_timestamp() AND q.attempt_count BETWEEN 1 AND 3
 AND q.source_url_sha256=p_canonical AND q.operation=p_operation;
 IF NOT FOUND OR NOT public.source_review_live(j) THEN RETURN; END IF;
 read_until:=public.source_fetch_evidence_until(j,p_target);
 IF read_until IS NULL THEN RETURN; END IF;
 SELECT b.canonical_url INTO source FROM public.bookmarks b WHERE b.id=j.bookmark_id AND b.owner_id=j.owner_id;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT s.expires_at INTO session_until FROM public.auth_sessions s WHERE s.id=j.session_id AND s.revoked_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 -- Owner, session, bookmark and restore guard are already locked by source_review_live.
 SELECT * INTO r FROM public.source_storage_rights x WHERE x.owner_id=j.owner_id
 AND x.canonical_url_sha256=p_canonical AND x.raw_content_sha256=p_hash AND x.final_url_sha256=p_target
 AND x.revoked_at IS NULL AND x.issued_at<=clock_timestamp() AND x.valid_until>clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 t:=clock_timestamp();
 IF LEAST(read_until,session_until,j.lease_until,j.expires_at,r.valid_until)<=t OR r.issued_at>t THEN RETURN; END IF;
 retention:=LEAST(r.valid_until,t+interval '30 days');
 INSERT INTO public.content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,
 raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,access_scope,content_trust,coverage,
 title,description,author,source_published_at,article_text,truncated,final_url_sha256)
 VALUES(j.owner_id,j.bookmark_id,source,j.operation,p_article->>'method',1,p_hash,t,retention,
 'STORAGE_APPROVED',r.rights_basis,r.rights_reference,'PRIVATE','UNTRUSTED_SOURCE',p_article->>'coverage',
 p_article->>'title',p_article->>'description',p_article->>'author',p_article->>'publishedAt',p_article->>'text',
 (p_article->>'truncated')::boolean,p_target)
 ON CONFLICT(owner_id,bookmark_id,raw_content_sha256,parser_version) DO NOTHING RETURNING id INTO found_id;
 IF FOUND THEN disposition:='CREATED';
 ELSE
  SELECT s.id INTO found_id FROM public.content_snapshots s WHERE s.owner_id=j.owner_id AND s.bookmark_id=j.bookmark_id
  AND s.raw_content_sha256=p_hash AND s.parser_version=1 AND s.canonical_url=source AND s.final_url_sha256=p_target
  AND s.rights_basis=r.rights_basis AND s.rights_reference=r.rights_reference AND s.retention_until>clock_timestamp()
  AND s.retention_until<=retention AND s.captured_at>=r.issued_at
  AND ROW(s.capture_method,s.coverage,s.title,s.description,s.author,s.source_published_at,s.article_text,s.truncated)
   IS NOT DISTINCT FROM ROW(p_article->>'method',p_article->>'coverage',p_article->>'title',p_article->>'description',
   p_article->>'author',p_article->>'publishedAt',p_article->>'text',(p_article->>'truncated')::boolean) FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  disposition:='UNCHANGED';
 END IF;
 -- Do not leave a new snapshot if the fence expires before completion.
 UPDATE public.source_capture_jobs q SET status='CAPTURED',result_code='SNAPSHOT_STORED',lease_id=NULL,lease_until=NULL,next_attempt_at=NULL
 WHERE q.id=j.id AND q.status='FETCH_LEASE' AND q.lease_id=p_lease
 AND LEAST(q.lease_until,q.expires_at,read_until,session_until,r.valid_until)>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'snapshot capture expired' USING ERRCODE='40001'; END IF;
 snapshot_id:=found_id;outcome:=disposition;RETURN NEXT;
END $body$;
REVOKE ALL ON FUNCTION public.store_source_fetch_snapshot(uuid,uuid,text,text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.store_source_fetch_snapshot(uuid,uuid,text,text,text,text,jsonb) TO source_fetch_worker;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN ('collection_api_runtime','snapshot_maintenance','source_review_worker','source_rights_operator')
 AND has_function_privilege(r.oid,'public.store_source_fetch_snapshot(uuid,uuid,text,text,text,text,jsonb)','EXECUTE'))
 THEN RAISE EXCEPTION 'unexpected snapshot capture privileges'; END IF;
END $verify$;
COMMIT;
