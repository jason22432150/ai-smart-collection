-- Index-only migration; no deletion during migration.
CREATE INDEX IF NOT EXISTS idx_auth_one_time_tokens_expiry ON auth_one_time_tokens(expires_at,id);
CREATE INDEX IF NOT EXISTS idx_auth_invitation_challenges_expiry ON auth_invitation_email_challenges(expires_at,id);
