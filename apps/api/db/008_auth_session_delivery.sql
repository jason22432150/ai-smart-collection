-- Existing rows and trusted refresh-only callers remain compatible (NULL deadline).
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS delivery_deadline timestamptz;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS delivery_confirmed_at timestamptz;
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='auth_sessions'::regclass AND conname='auth_sessions_delivery_check') THEN
    ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_delivery_check CHECK (
      delivery_confirmed_at IS NULL OR
      (delivery_deadline IS NOT NULL AND delivery_confirmed_at <= delivery_deadline)
    );
  END IF;
END $migration$;
