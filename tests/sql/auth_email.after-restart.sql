\set ON_ERROR_STOP on
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM auth_one_time_tokens t
    JOIN auth_users u ON u.id=t.user_id
    WHERE u.username='ci-auth-persist'
      AND t.purpose='EMAIL_VERIFY'
      AND t.token_hash=repeat('c',64)
      AND t.email_snapshot='persist@example.test'
      AND t.consumed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'AUTH-02a target-bound token lost across migration restart';
  END IF;
END $test$;
SELECT 'AUTH-02a target binding persisted on reused volume' AS result;
