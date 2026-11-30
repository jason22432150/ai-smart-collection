\set ON_ERROR_STOP on
BEGIN;
DO $test$
DECLARE
 a uuid;
 b uuid;
 x uuid;
 y uuid;
 demo uuid;
 caught boolean;
 url text := 'https://example.test/acl-fixture';
BEGIN
 INSERT INTO auth_users(username) VALUES('ci-acl-a') RETURNING id INTO a;
 INSERT INTO auth_users(username) VALUES('ci-acl-b') RETURNING id INTO b;
 INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES(a,url,url) RETURNING id INTO x;
 INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES(b,url,url) RETURNING id INTO y;
 IF x=y THEN RAISE EXCEPTION 'owners collapsed'; END IF;
 IF (SELECT auth_owner_id FROM bookmarks WHERE id=x) IS DISTINCT FROM a THEN RAISE EXCEPTION 'incorrect auth owner'; END IF;
 INSERT INTO bookmark_ingest_requests(owner_id,client_request_id,canonical_url,bookmark_id) VALUES(a,'same-request',url,x),(b,'same-request',url,y);
 caught:=false;
 BEGIN
  INSERT INTO bookmark_ingest_requests(owner_id,client_request_id,canonical_url,bookmark_id) VALUES(a,'foreign',url,y);
 EXCEPTION WHEN foreign_key_violation THEN caught:=true;
 END;
 IF NOT caught THEN RAISE EXCEPTION 'cross-owner ledger accepted'; END IF;
 caught:=false;
 BEGIN
  INSERT INTO bookmark_ingest_requests(owner_id,client_request_id,canonical_url,bookmark_id) VALUES(a,'wrong-url','https://example.test/other',x);
 EXCEPTION WHEN foreign_key_violation THEN caught:=true;
 END;
 IF NOT caught THEN RAISE EXCEPTION 'mismatched ledger URL accepted'; END IF;
 caught:=false;
 BEGIN
  INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES(gen_random_uuid(),url,url);
 EXCEPTION WHEN foreign_key_violation THEN caught:=true;
 END;
 IF NOT caught THEN RAISE EXCEPTION 'unknown owner accepted'; END IF;
 caught:=false;
 BEGIN
  DELETE FROM auth_users WHERE id=a;
 EXCEPTION WHEN foreign_key_violation THEN caught:=true;
 END;
 IF NOT caught THEN RAISE EXCEPTION 'account deletion lost owned data'; END IF;
 caught:=false;
 BEGIN
  INSERT INTO auth_users(id,username) VALUES('00000000-0000-4000-8000-000000000001','ci-fake-demo');
 EXCEPTION WHEN check_violation THEN caught:=true;
 END;
 IF NOT caught THEN RAISE EXCEPTION 'reserved demo identity accepted'; END IF;
 INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES('00000000-0000-4000-8000-000000000001',url,url) RETURNING id INTO demo;
 IF (SELECT auth_owner_id FROM bookmarks WHERE id=demo) IS NOT NULL THEN RAISE EXCEPTION 'demo assigned to auth user'; END IF;
 INSERT INTO bookmark_ingest_requests(owner_id,client_request_id,canonical_url,bookmark_id) VALUES('00000000-0000-4000-8000-000000000001','same-request',url,demo);
 DELETE FROM bookmarks WHERE id=x;
 IF EXISTS(SELECT 1 FROM bookmark_ingest_requests WHERE bookmark_id=x) THEN RAISE EXCEPTION 'ledger cascade failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM bookmarks WHERE id=y) THEN RAISE EXCEPTION 'foreign bookmark lost'; END IF;
END $test$;
ROLLBACK;
-- Original seeded data remains isolated, including after repeated migration.
DO $test$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM bookmarks WHERE owner_id='00000000-0000-4000-8000-000000000001' AND auth_owner_id IS NULL AND canonical_url='https://example.com/m0-preexisting') THEN RAISE EXCEPTION 'legacy demo fixture missing'; END IF;
END $test$;
