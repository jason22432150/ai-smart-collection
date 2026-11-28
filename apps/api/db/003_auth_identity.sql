-- AUTH-01 schema only: no live auth endpoints or production ACL yet.
-- Run AFTER 001_init.sql and 002_bookmark_requests.sql.
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS auth_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username citext NOT NULL UNIQUE CHECK (char_length(trim(username::text)) BETWEEN 3 AND 40),
  primary_email citext,
  email_verified_at timestamptz,
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE','LOCKED','DELETION_PENDING')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Email is intentionally not a cross-provider linking key.

CREATE TABLE IF NOT EXISTS auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('EMAIL','GOOGLE','APPLE')),
  provider_subject text NOT NULL CHECK (char_length(provider_subject) BETWEEN 1 AND 512),
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (provider, provider_subject),
  CHECK (
    (provider='EMAIL' AND password_hash IS NOT NULL AND password_hash LIKE '$argon2id$%')
    OR (provider IN ('GOOGLE','APPLE') AND password_hash IS NULL)
  ),
  CHECK (provider<>'EMAIL' OR provider_subject = lower(provider_subject))
);
CREATE INDEX IF NOT EXISTS idx_auth_identities_user ON auth_identities(user_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$'),
  refresh_family_id uuid NOT NULL,
  device_label text CHECK (device_label IS NULL OR char_length(device_label)<=120),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expire ON auth_sessions(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_family ON auth_sessions(refresh_family_id);

CREATE TABLE IF NOT EXISTS auth_one_time_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('EMAIL_VERIFY','PASSWORD_RESET','EMAIL_CHANGE')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_purpose ON auth_one_time_tokens(user_id, purpose);
