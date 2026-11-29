-- AUTH-03c4: bounded retention scans, no data deletion during migration.
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expire_id ON auth_sessions(expires_at,id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_owner_family_expire ON auth_sessions(user_id,refresh_family_id,expires_at);
