\set ON_ERROR_STOP on
\getenv runtime_password PRIVATE_API_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE collection_api_runtime LOGIN PASSWORD :'runtime_password';
COMMIT;
