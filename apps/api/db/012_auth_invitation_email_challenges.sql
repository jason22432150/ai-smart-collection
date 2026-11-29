-- No pre-created account: mailbox proof and invitation are required together.
CREATE TABLE IF NOT EXISTS auth_invitation_email_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL REFERENCES auth_invitations(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at>created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_invitation_challenges_invite ON auth_invitation_email_challenges(invitation_id,expires_at);
