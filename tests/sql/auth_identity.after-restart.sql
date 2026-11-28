\set ON_ERROR_STOP on
DO $test$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users WHERE username='ci-auth-persist') THEN
  RAISE EXCEPTION 'auth_users record lost across migration restart';
 END IF;
 IF NOT EXISTS (
   SELECT 1 FROM auth_identities i JOIN auth_users u ON u.id=i.user_id
   WHERE u.username='ci-auth-persist' AND i.provider='APPLE' AND i.provider_subject='ci-persist-apple-sub'
 ) THEN
  RAISE EXCEPTION 'auth_identities record lost across migration restart';
 END IF;
END $test$;
SELECT 'AUTH-01 records survived migration restart' AS result;
