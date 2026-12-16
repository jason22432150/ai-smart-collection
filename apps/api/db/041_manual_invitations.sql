-- A MANUAL proof is an operator admission, never proof of mailbox ownership.
-- Existing EMAIL and GOOGLE invitations keep their original verification rules.
BEGIN;
ALTER TABLE auth_invitations DROP CONSTRAINT IF EXISTS auth_invitations_provider_check;
ALTER TABLE auth_invitations ADD CONSTRAINT auth_invitations_provider_check CHECK (
  provider IN ('EMAIL','GOOGLE') OR
  (provider='MANUAL' AND expires_at <= created_at + interval '1 hour')
);
COMMIT;
