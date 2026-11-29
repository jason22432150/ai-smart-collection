-- Private admission: fail closed for unapproved accounts; never restore suspended accounts on rerun.
BEGIN;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='auth_users' AND column_name='admission_status') THEN
  ALTER TABLE auth_users ADD COLUMN admission_status text NOT NULL DEFAULT 'PENDING' CHECK (admission_status IN ('PENDING','APPROVED','SUSPENDED'));
  UPDATE auth_users u SET admission_status='APPROVED' WHERE EXISTS (SELECT 1 FROM auth_invitations i WHERE i.redeemed_user_id=u.id AND i.consumed_at IS NOT NULL);
  UPDATE auth_sessions s SET revoked_at=clock_timestamp() WHERE s.revoked_at IS NULL AND EXISTS (SELECT 1 FROM auth_users u WHERE u.id=s.user_id AND u.admission_status<>'APPROVED');
  -- Keep v2 names so repeat execution of historical migration 010 remains a no-op.
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_type_v2_check;
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_shape_v2_check;
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_type_v2_check CHECK (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','DEVICE_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL','PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED'));
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_shape_v2_check CHECK (
   (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL') AND actor_family_id IS NOT NULL AND target_family_id IS NULL)
   OR (event_type='DEVICE_REVOKED' AND actor_family_id IS NOT NULL AND target_family_id IS NOT NULL AND actor_family_id<>target_family_id)
   OR (event_type IN ('PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED') AND actor_family_id IS NULL AND target_family_id IS NULL)
  );
 END IF;
END $migration$;
COMMIT;
