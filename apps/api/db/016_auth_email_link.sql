BEGIN;
CREATE TABLE IF NOT EXISTS auth_email_link_challenges (
 session_id uuid PRIMARY KEY REFERENCES auth_sessions(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 identity_id uuid NOT NULL REFERENCES auth_identities(id) ON DELETE CASCADE,
 target_email citext NOT NULL CHECK (char_length(target_email::text) BETWEEN 3 AND 254 AND target_email::text=lower(target_email::text)),
 token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL CHECK (expires_at>created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_email_link_expiry ON auth_email_link_challenges(expires_at);
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='auth_security_events'::regclass AND conname='auth_security_events_type_v2_check' AND pg_get_constraintdef(oid) LIKE '%EMAIL_LINKED%') THEN
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_type_v2_check;
  ALTER TABLE auth_security_events DROP CONSTRAINT auth_security_events_shape_v2_check;
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_type_v2_check CHECK (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','GOOGLE_LINKED','EMAIL_LINKED','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','DEVICE_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL','PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED'));
  ALTER TABLE auth_security_events ADD CONSTRAINT auth_security_events_shape_v2_check CHECK (
   (event_type IN ('EMAIL_LOGIN','GOOGLE_LOGIN','APPLE_LOGIN','GOOGLE_LINKED','EMAIL_LINKED','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL') AND actor_family_id IS NOT NULL AND target_family_id IS NULL)
   OR (event_type='DEVICE_REVOKED' AND actor_family_id IS NOT NULL AND target_family_id IS NOT NULL AND actor_family_id<>target_family_id)
   OR (event_type IN ('PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED') AND actor_family_id IS NULL AND target_family_id IS NULL)
  );
 END IF;
END $migration$;
COMMIT;
