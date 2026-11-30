BEGIN;
ALTER TABLE auth_oidc_attempts ADD COLUMN IF NOT EXISTS callback_outcome text;
ALTER TABLE auth_oidc_attempts ADD COLUMN IF NOT EXISTS callback_ciphertext bytea;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='auth_oidc_attempts'::regclass AND conname='auth_oidc_callback_shape') THEN
  ALTER TABLE auth_oidc_attempts ADD CONSTRAINT auth_oidc_callback_shape CHECK (
   (callback_outcome IS NULL AND callback_ciphertext IS NULL)
   OR (callback_outcome IS NOT NULL AND callback_outcome='CODE' AND callback_ciphertext IS NOT NULL AND octet_length(callback_ciphertext) BETWEEN 29 AND 4124)
   OR (callback_outcome IS NOT NULL AND callback_outcome='CANCELLED' AND callback_ciphertext IS NULL)
  );
 END IF;
END $migration$;
COMMIT;
