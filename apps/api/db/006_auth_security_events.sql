-- AUTH-03c3: typed, minimal security events; no arbitrary metadata or secrets.
CREATE TABLE IF NOT EXISTS auth_security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN (
    'EMAIL_LOGIN','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED',
    'DEVICE_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL','PASSWORD_RESET'
  )),
  actor_family_id uuid,
  target_family_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (event_type IN ('EMAIL_LOGIN','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL') AND actor_family_id IS NOT NULL AND target_family_id IS NULL)
    OR (event_type='DEVICE_REVOKED' AND actor_family_id IS NOT NULL AND target_family_id IS NOT NULL AND actor_family_id<>target_family_id)
    OR (event_type='PASSWORD_RESET' AND actor_family_id IS NULL AND target_family_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_auth_security_events_user_time ON auth_security_events(user_id,occurred_at DESC,id);
CREATE INDEX IF NOT EXISTS idx_auth_security_events_time ON auth_security_events(occurred_at,id);
