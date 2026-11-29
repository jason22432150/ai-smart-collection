-- AUTH-02e3: short-lived encrypted mail requests; no plaintext token or email.
CREATE TABLE IF NOT EXISTS auth_mail_requests (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('EMAIL_VERIFY','PASSWORD_RESET')),
  encrypted_email bytea NOT NULL CHECK (octet_length(encrypted_email) BETWEEN 29 AND 282),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '5 minutes'),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_mail_requests_claim ON auth_mail_requests(created_at,id);
CREATE INDEX IF NOT EXISTS idx_auth_mail_requests_expiry ON auth_mail_requests(expires_at);
