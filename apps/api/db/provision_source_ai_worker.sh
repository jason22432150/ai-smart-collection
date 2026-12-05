#!/bin/sh
set -eu
case "$SOURCE_AI_WORKER_MODE" in loopback-only|private-mtls) ;; *) exit 1;; esac
case "$SOURCE_AI_WORKER_DB_PASSWORD" in *[!0-9a-f]*) exit 1;; esac
test "${#SOURCE_AI_WORKER_DB_PASSWORD}" -eq 64
test "$(printf '%s' "$SOURCE_AI_WORKER_DB_PASSWORD" | fold -w1 | sort -u | wc -l)" -ge 8
for other in "$PGPASSWORD" "$PRIVATE_API_DB_PASSWORD" "$PRIVATE_REDIS_PASSWORD" "$SOURCE_REVIEW_DB_PASSWORD" "$SNAPSHOT_MAINTENANCE_DB_PASSWORD"; do
  test "$SOURCE_AI_WORKER_DB_PASSWORD" != "$other"
done
psql -X -q -v ON_ERROR_STOP=1 -h postgres -U smart_collection -d smart_collection -f /ai/provision.sql
