-- Private admission: no invitation auto-created for existing users.
CREATE TABLE IF NOT EXISTS auth_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  target_email citext NOT NULL CHECK (char_length(target_email::text) BETWEEN 3 AND 254 AND target_email::text=lower(target_email::text)),
  provider text NOT NULL CHECK (provider IN ('EMAIL','GOOGLE')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  consumed_at timestamptz,
  redeemed_user_id uuid REFERENCES auth_users(id) ON DELETE SET NULL,
  CHECK (expires_at>created_at),
  CHECK (NOT (revoked_at IS NOT NULL AND consumed_at IS NOT NULL)),
  CHECK (redeemed_user_id IS NULL OR consumed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_auth_invitations_expiry ON auth_invitations(expires_at,id);
CREATE INDEX IF NOT EXISTS idx_auth_invitations_redeemed ON auth_invitations(redeemed_user_id) WHERE redeemed_user_id IS NOT NULL;
