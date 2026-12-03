BEGIN;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='auth_security_events'::regclass AND conname='auth_security_events_type_v2_check' AND pg_get_constraintdef(oid) LIKE '%OPERATOR_SESSIONS_REVOKED%') THEN
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_type_v2_check;
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_shape_v2_check;
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_type_v2_check CHECK (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','GOOGLE_LINKED','EMAIL_LINKED','GOOGLE_UNLINKED','EMAIL_UNLINKED','PASSWORD_CHANGED','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','DEVICE_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL','PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED','OPERATOR_SESSIONS_REVOKED'));
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_shape_v2_check CHECK (
   (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','GOOGLE_LINKED','EMAIL_LINKED','GOOGLE_UNLINKED','EMAIL_UNLINKED','PASSWORD_CHANGED','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL') AND actor_family_id IS NOT NULL AND target_family_id IS NULL)
   OR (event_type='DEVICE_REVOKED' AND actor_family_id IS NOT NULL AND target_family_id IS NOT NULL AND actor_family_id<>target_family_id)
   OR (event_type IN ('PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED','OPERATOR_SESSIONS_REVOKED') AND actor_family_id IS NULL AND target_family_id IS NULL)
  );
 END IF;
END $migration$;
COMMIT;
