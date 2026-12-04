-- Disposable PostgreSQL only, all mutations rolled back.
BEGIN;
DO $test$
DECLARE
 a uuid := gen_random_uuid();
 b uuid := gen_random_uuid();
 ba uuid := gen_random_uuid();
 stamp timestamptz := clock_timestamp()-interval '1 second';
 url text := 'https://article.example.org/rights';
 source_hash text := repeat('a',64);
 content_hash text := repeat('b',64);
 final_hash text := repeat('c',64);
BEGIN
 INSERT INTO auth_users(id,username) VALUES(a,'rights_'||substr(a::text,1,12)),(b,'rights_'||substr(b::text,1,12));
 INSERT INTO bookmarks(id,owner_id,original_url,canonical_url) VALUES(ba,a,url,url);
 INSERT INTO source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until)
 VALUES(a,source_hash,content_hash,final_hash,'LICENSE_PERMITS_STORAGE','fixture-license:1',stamp,stamp+interval '1 day'),
       (b,source_hash,content_hash,final_hash,'OWNER_AUTHORIZED','fixture-owner:1',stamp,stamp+interval '1 day');
 BEGIN
  INSERT INTO source_storage_rights SELECT owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,'other-ref',issued_at,valid_until,NULL FROM source_storage_rights WHERE owner_id=a;
  RAISE EXCEPTION 'duplicate rights accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  INSERT INTO source_storage_rights VALUES(gen_random_uuid(),source_hash,content_hash,final_hash,'OWNER_AUTHORIZED','fixture',stamp,stamp+interval '1 day',NULL);
  RAISE EXCEPTION 'foreign owner accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  INSERT INTO source_storage_rights VALUES(a,source_hash,repeat('d',64),final_hash,'UNKNOWN','fixture',stamp,stamp+interval '1 day',NULL);
  RAISE EXCEPTION 'unknown rights accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO source_storage_rights VALUES(a,source_hash,repeat('d',64),final_hash,'OWNER_AUTHORIZED','https://example.org/?token=secret',stamp,stamp+interval '1 day',NULL);
  RAISE EXCEPTION 'invalid reference accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO source_storage_rights VALUES(a,source_hash,repeat('d',64),final_hash,'OWNER_AUTHORIZED','fixture',stamp,'infinity',NULL);
  RAISE EXCEPTION 'infinite rights accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO source_storage_rights VALUES(a,source_hash,repeat('d',64),final_hash,'OWNER_AUTHORIZED','fixture',stamp,stamp+interval '31 days',NULL);
  RAISE EXCEPTION 'excess rights window accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE source_storage_rights SET valid_until=stamp+interval '2 days' WHERE owner_id=a;
  RAISE EXCEPTION 'rights extension accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE source_storage_rights SET final_url_sha256=repeat('e',64),revoked_at=clock_timestamp() WHERE owner_id=a;
  RAISE EXCEPTION 'identity mutation accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE source_storage_rights SET revoked_at=clock_timestamp()+interval '1 day' WHERE owner_id=a;
  RAISE EXCEPTION 'future revocation accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 UPDATE source_storage_rights SET revoked_at=clock_timestamp() WHERE owner_id=a;
 BEGIN
  UPDATE source_storage_rights SET revoked_at=NULL WHERE owner_id=a;
  RAISE EXCEPTION 'revocation reversed';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE source_storage_rights SET rights_reference='replacement' WHERE owner_id=a;
  RAISE EXCEPTION 'revoked record replaced';
 EXCEPTION WHEN check_violation THEN NULL; END;
 DELETE FROM bookmarks WHERE id=ba AND owner_id=a;
 INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES(a,url,url);
 IF NOT EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id=a AND revoked_at IS NOT NULL) THEN RAISE EXCEPTION 'revocation lost after bookmark recreation'; END IF;
 IF NOT EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id=b AND revoked_at IS NULL) THEN RAISE EXCEPTION 'cross-owner revocation'; END IF;
 DELETE FROM bookmarks WHERE owner_id=a;
 DELETE FROM auth_users WHERE id=a;
 IF EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id=a) OR NOT EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id=b) THEN RAISE EXCEPTION 'account cascade isolation failed'; END IF;
END $test$;
ROLLBACK;
