\set ON_ERROR_STOP on
DO $test$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM auth_security_events e JOIN auth_users u ON u.id=e.user_id
   WHERE u.username='ci-auth-persist' AND e.event_type='PASSWORD_RESET'
 ) THEN
  RAISE EXCEPTION 'auth security event lost across migration restart';
 END IF;
 IF NOT EXISTS (
   SELECT 1 FROM pg_constraint
   WHERE conrelid='auth_security_events'::regclass
   AND conname='auth_security_events_type_v2_check'
   AND pg_get_constraintdef(oid) LIKE '%PASSWORD_CHANGED%'
 ) OR NOT EXISTS (
   SELECT 1 FROM pg_constraint
   WHERE conrelid='auth_security_events'::regclass
   AND conname='auth_security_events_shape_v2_check'
   AND pg_get_constraintdef(oid) LIKE '%PASSWORD_CHANGED%'
 ) THEN
  RAISE EXCEPTION 'password change audit constraint lost across migration restart';
 END IF;
 IF NOT EXISTS (
   SELECT 1 FROM pg_constraint WHERE conrelid='auth_security_events'::regclass
   AND conname='auth_security_events_type_v2_check' AND pg_get_constraintdef(oid) LIKE '%OPERATOR_SESSIONS_REVOKED%'
 ) OR NOT EXISTS (
   SELECT 1 FROM pg_constraint WHERE conrelid='auth_security_events'::regclass
   AND conname='auth_security_events_shape_v2_check' AND pg_get_constraintdef(oid) LIKE '%OPERATOR_SESSIONS_REVOKED%'
 ) THEN RAISE EXCEPTION 'operator revoke audit constraint lost across migration restart';
 END IF;
END $test$;
SELECT 'AUTH-03c3 audit event survived migration restart' AS result;
