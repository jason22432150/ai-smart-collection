-- AUTH-04a: internal, short-lived sign-in attempts; no provider identity linkage.
CREATE TABLE IF NOT EXISTS auth_oidc_attempts (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  binding_hash text NOT NULL CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
  provider text NOT NULL CHECK (provider IN ('GOOGLE','APPLE')),
  profile_id text NOT NULL CHECK (profile_id ~ '^[a-z0-9_-]{1,64}$'),
  config_hash text NOT NULL CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_oidc_attempts_expiry ON auth_oidc_attempts(expires_at);
