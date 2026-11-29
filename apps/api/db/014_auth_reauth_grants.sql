-- Short-lived action-specific reauthentication; no plaintext grants.
CREATE TABLE IF NOT EXISTS auth_reauth_grants (
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose='LINK_GOOGLE'),
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES auth_identities(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (session_id,purpose),
  CHECK (expires_at>created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_reauth_grants_expiry ON auth_reauth_grants(expires_at);
