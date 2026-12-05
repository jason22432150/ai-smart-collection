\set ON_ERROR_STOP on
\getenv ai_password SOURCE_AI_WORKER_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_ai_worker LOGIN PASSWORD :'ai_password';
COMMIT;
