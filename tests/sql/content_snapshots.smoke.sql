-- Disposable PostgreSQL CI only. All mutations rolled back.
BEGIN;
DO $test$
DECLARE
 a uuid := gen_random_uuid();
 b uuid := gen_random_uuid();
 ba uuid := gen_random_uuid();
 bb uuid := gen_random_uuid();
 demo uuid := gen_random_uuid();
 sid uuid;
 h text := repeat('a',64);
 u text := 'https://article.example.org/test';
 stamp timestamptz := clock_timestamp();
BEGIN
 INSERT INTO auth_users(id,username) VALUES(a,'snap_'||substr(a::text,1,12)),(b,'snap_'||substr(b::text,1,12));
 INSERT INTO bookmarks(id,owner_id,original_url,canonical_url) VALUES(ba,a,u,u),(bb,b,u,u),(demo,'00000000-0000-4000-8000-000000000001',u||'/demo',u||'/demo');
 INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text)
 VALUES(a,ba,u,'INITIAL_CAPTURE','HTML_ARTICLE',1,h,stamp,stamp+interval '1 day','STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license','PARTIAL','測試文章') RETURNING id INTO sid;
 -- Same hash across distinct owners is independent; changed hash is a new version.
 INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text)
 VALUES(b,bb,u,'INITIAL_CAPTURE','HTML_ARTICLE',1,h,stamp,stamp+interval '1 day','STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license','PARTIAL','測試文章'),
       (a,ba,u,'REFRESH_SOURCE','HTML_ARTICLE',1,repeat('b',64),stamp,stamp+interval '1 day','STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license','PARTIAL','更新內容');
 IF (SELECT count(*) FROM content_snapshots WHERE owner_id=a AND bookmark_id=ba)<>2 THEN RAISE EXCEPTION 'version count mismatch'; END IF;
 BEGIN
  INSERT INTO content_snapshots SELECT gen_random_uuid(),owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,access_scope,content_trust,coverage,title,description,author,source_published_at,article_text,truncated FROM content_snapshots WHERE id=sid;
  RAISE EXCEPTION 'duplicate accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET owner_id=b WHERE id=sid;
  RAISE EXCEPTION 'cross-owner accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET canonical_url=u||'/wrong' WHERE id=sid;
  RAISE EXCEPTION 'wrong source accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET owner_id='00000000-0000-4000-8000-000000000001',bookmark_id=demo,canonical_url=u||'/demo' WHERE id=sid;
  RAISE EXCEPTION 'demo accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET rights_status='UNKNOWN' WHERE id=sid;
  RAISE EXCEPTION 'unapproved storage accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET retention_until=stamp+interval '31 days' WHERE id=sid;
  RAISE EXCEPTION 'excess retention accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET retention_until='infinity' WHERE id=sid;
  RAISE EXCEPTION 'infinite retention accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET access_scope='PUBLIC' WHERE id=sid;
  RAISE EXCEPTION 'public scope accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET article_text=NULL WHERE id=sid;
  RAISE EXCEPTION 'invalid coverage accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE content_snapshots SET article_text=repeat('x',64001) WHERE id=sid;
  RAISE EXCEPTION 'oversized article accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 -- Legacy rows retain NULL provenance. A syntactically valid digest is not
 -- proof of a historical redirect and cannot be backfilled.
 IF EXISTS(SELECT 1 FROM content_snapshots WHERE id=sid AND final_url_sha256 IS NOT NULL) THEN RAISE EXCEPTION 'legacy provenance invented'; END IF;
 BEGIN
  UPDATE content_snapshots SET final_url_sha256=repeat('c',64) WHERE id=sid;
  RAISE EXCEPTION 'legacy provenance backfilled';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text,final_url_sha256)
  VALUES(a,ba,u,'INITIAL_CAPTURE','PLAIN_TEXT',3,h,stamp,stamp+interval '1 day','STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license','PARTIAL','fixture','invalid');
  RAISE EXCEPTION 'invalid final URL hash accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 DELETE FROM bookmarks WHERE id=ba AND owner_id=a;
 IF EXISTS(SELECT 1 FROM content_snapshots WHERE bookmark_id=ba) OR NOT EXISTS(SELECT 1 FROM content_snapshots WHERE bookmark_id=bb AND owner_id=b) THEN RAISE EXCEPTION 'cascade isolation failed'; END IF;
END $test$;
ROLLBACK;
