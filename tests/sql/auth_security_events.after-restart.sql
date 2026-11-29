\set ON_ERROR_STOP on
DO $test$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM auth_security_events e JOIN auth_users u ON u.id=e.user_id
   WHERE u.username='ci-auth-persist' AND e.event_type='PASSWORD_RESET'
 ) THEN
  RAISE EXCEPTION 'auth security event lost across migration restart';
 END IF;
END $test$;
SELECT 'AUTH-03c3 audit event survived migration restart' AS result;
