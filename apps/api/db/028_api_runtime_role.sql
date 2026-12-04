-- SOURCE-04a2a: prepare a separate runtime role. Do not switch live API yet.
BEGIN;
DO $role$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='collection_api_runtime') THEN
  CREATE ROLE collection_api_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 SELECT * INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='collection_api_runtime';
 IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
 OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 OR has_schema_privilege(r.oid,'public','CREATE')
 THEN RAISE EXCEPTION 'unsafe API runtime role'; END IF;
END $role$;
GRANT USAGE ON SCHEMA public TO collection_api_runtime;
-- Explicit existing application tables, not ALL TABLES or future tables.
GRANT SELECT,INSERT,UPDATE ON public.auth_users TO collection_api_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.auth_identities,public.auth_sessions,
 public.auth_one_time_tokens,public.auth_mail_requests,public.auth_oidc_attempts,
 public.auth_invitation_email_challenges,public.auth_reauth_grants,public.auth_email_link_challenges,
 public.bookmarks,public.bookmark_ingest_requests TO collection_api_runtime;
GRANT SELECT,UPDATE ON public.auth_invitations TO collection_api_runtime;
GRANT SELECT,INSERT ON public.auth_security_events TO collection_api_runtime;
-- The current API must not access the unreleased snapshot subsystem.
-- Reject accidental privilege drift, including inherited PUBLIC grants.
DO $verify$
DECLARE r oid; c record;
BEGIN
 SELECT oid INTO STRICT r FROM pg_catalog.pg_roles WHERE rolname='collection_api_runtime';
 FOR c IN SELECT t.oid,t.relname FROM pg_catalog.pg_class t
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 WHERE n.nspname='public' AND t.relkind IN ('r','p','v','m','f')
 LOOP
  IF has_table_privilege(r,c.oid,'TRUNCATE,REFERENCES,TRIGGER') OR
     has_any_column_privilege(r,c.oid,'REFERENCES')
  THEN RAISE EXCEPTION 'excess API runtime privilege'; END IF;
  IF c.relname NOT IN ('auth_users','auth_identities','auth_sessions','auth_one_time_tokens',
   'auth_mail_requests','auth_oidc_attempts','auth_invitation_email_challenges','auth_reauth_grants',
   'auth_email_link_challenges','bookmarks','bookmark_ingest_requests','auth_invitations','auth_security_events')
  AND (has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE'))
  THEN RAISE EXCEPTION 'unexpected API runtime table privilege'; END IF;
  IF c.relname IN ('auth_users','auth_invitations','auth_security_events') AND has_table_privilege(r,c.oid,'DELETE')
  THEN RAISE EXCEPTION 'unexpected API runtime delete privilege'; END IF;
  IF c.relname='auth_security_events' AND (has_table_privilege(r,c.oid,'UPDATE') OR has_any_column_privilege(r,c.oid,'UPDATE'))
  THEN RAISE EXCEPTION 'unexpected audit update privilege'; END IF;
  IF c.relname='auth_invitations' AND (has_table_privilege(r,c.oid,'INSERT') OR has_any_column_privilege(r,c.oid,'INSERT'))
  THEN RAISE EXCEPTION 'unexpected invitation issuance privilege'; END IF;
 END LOOP;
 IF has_function_privilege(r,'public.run_snapshot_maintenance(text,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected snapshot maintenance privilege'; END IF;
END $verify$;
COMMIT;
