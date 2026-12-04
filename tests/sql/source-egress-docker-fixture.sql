-- CI fixture only. Run as disposable database owner, never on a real database.
\getenv fetch_password CI_FETCH_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_fetch_worker LOGIN PASSWORD :'fetch_password';
INSERT INTO public.auth_users(id,username,admission_status) VALUES
 ('e5000000-0000-4000-8000-000000000001','ci-egress-owner','APPROVED');
INSERT INTO public.auth_identities(user_id,provider,provider_subject)
 VALUES ('e5000000-0000-4000-8000-000000000001','GOOGLE','ci-isolated-google-subject');
INSERT INTO public.auth_sessions(id,user_id,refresh_token_hash,refresh_family_id,expires_at)
 VALUES ('e5000000-0000-4000-8000-000000000002','e5000000-0000-4000-8000-000000000001',
 encode(gen_random_bytes(32),'hex'),gen_random_uuid(),clock_timestamp()+interval '20 minutes');
INSERT INTO public.bookmarks(id,owner_id,canonical_url,original_url)
SELECT v.id::uuid,'e5000000-0000-4000-8000-000000000001','https://article.example.org/'||v.path,'https://article.example.org/'||v.path
FROM (VALUES ('e5000000-0000-4000-8000-000000000003','fixture'),('e5000000-0000-4000-8000-000000000004','redirect'),('e5000000-0000-4000-8000-000000000005','unapproved')) v(id,path);
-- Deliberately no /fixture target right for the /redirect original.
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
SELECT owner_id,encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),
 'INITIAL_CAPTURE','LICENSE_PERMITS_TRANSIENT_READ','ci:isolated-docker',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '20 minutes'
FROM public.bookmarks WHERE id IN ('e5000000-0000-4000-8000-000000000003','e5000000-0000-4000-8000-000000000004');
COMMIT;
