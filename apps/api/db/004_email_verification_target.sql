-- AUTH-02a: bind new EMAIL_VERIFY tokens to the email address at issuance.
-- Existing rows remain for historical record; old unbound tokens cannot be consumed.
ALTER TABLE auth_one_time_tokens
  ADD COLUMN IF NOT EXISTS email_snapshot citext;
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='auth_one_time_tokens'::regclass
      AND conname='auth_email_verify_target_required'
  ) THEN
    ALTER TABLE auth_one_time_tokens
      ADD CONSTRAINT auth_email_verify_target_required
      CHECK (purpose <> 'EMAIL_VERIFY' OR email_snapshot IS NOT NULL) NOT VALID;
  END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS idx_auth_email_verify_unconsumed
  ON auth_one_time_tokens(user_id, purpose, expires_at)
  WHERE consumed_at IS NULL;
