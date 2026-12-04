-- Disposable CI database only. The worker must commit deletion in a separate process.
BEGIN;
INSERT INTO auth_users(id,username) VALUES('e0000000-0000-4000-8000-000000000301','snapshot_worker_fixture');
INSERT INTO bookmarks(id,owner_id,canonical_url,original_url)
VALUES('e0000000-0000-4000-8000-000000000302','e0000000-0000-4000-8000-000000000301','https://article.example.org/maintenance-ci','https://article.example.org/maintenance-ci');
INSERT INTO content_snapshots(id,owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text,final_url_sha256)
SELECT v.id::uuid,'e0000000-0000-4000-8000-000000000301','e0000000-0000-4000-8000-000000000302','https://article.example.org/maintenance-ci','INITIAL_CAPTURE','PLAIN_TEXT',1,repeat(v.hash,64),clock_timestamp()-interval '2 days',clock_timestamp()+v.lifetime,'STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','worker-fixture:1','PARTIAL','CI fixture',encode(sha256(convert_to('https://article.example.org/maintenance-ci','UTF8')),'hex')
FROM (VALUES ('e0000000-0000-4000-8000-000000000303','a',interval '-1 day'),('e0000000-0000-4000-8000-000000000304','b',interval '1 day'),('e0000000-0000-4000-8000-000000000305','c',interval '1 day')) v(id,hash,lifetime);
INSERT INTO source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until,revoked_at)
SELECT 'e0000000-0000-4000-8000-000000000301',encode(sha256(convert_to('https://article.example.org/maintenance-ci','UTF8')),'hex'),repeat(v.hash,64),encode(sha256(convert_to('https://article.example.org/maintenance-ci','UTF8')),'hex'),'LICENSE_PERMITS_STORAGE','worker-fixture:1',clock_timestamp()-interval '3 days',clock_timestamp()+interval '2 days',v.revoked
FROM (VALUES ('b',clock_timestamp()-interval '1 day'),('c',NULL::timestamptz)) v(hash,revoked);
COMMIT;
