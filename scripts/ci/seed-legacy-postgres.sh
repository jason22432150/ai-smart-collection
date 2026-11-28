#!/usr/bin/env bash
set -Eeuo pipefail
# Runs only in the disposable GitHub Actions integration environment.
compose=(docker compose --env-file .env -f infra/compose.yaml)
"${compose[@]}" up -d --wait postgres
missing="$("${compose[@]}" exec -T postgres psql -U smart_collection -d smart_collection -At -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.bookmark_ingest_requests') IS NULL;")"
if [[ "$missing" != "t" ]]; then
  echo "::error::Before migration 002, request ledger must not exist"
  exit 1
fi
"${compose[@]}" exec -T postgres psql -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 -c \
  "INSERT INTO bookmarks (owner_id, original_url, canonical_url, user_intent) VALUES ('00000000-0000-4000-8000-000000000001','https://example.com/m0-preexisting','https://example.com/m0-preexisting','legacy test fixture') ON CONFLICT (owner_id, canonical_url) DO NOTHING;"
echo "PASS: existing bookmark saved before migration 002."
