#!/usr/bin/env bash
set -Eeuo pipefail
compose=(docker compose --env-file .env -f infra/compose.yaml)
snapshot() {
  "${compose[@]}" exec -T postgres psql -U smart_collection -d smart_collection -At -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT id::text FROM bookmarks WHERE owner_id='00000000-0000-4000-8000-000000000001' AND canonical_url='https://example.com/m0-preexisting' LIMIT 1) || '|' || (SELECT count(*)::text FROM bookmarks) || '|' || (SELECT count(*)::text FROM bookmark_ingest_requests);"
}
count="$("${compose[@]}" exec -T postgres psql -U smart_collection -d smart_collection -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM bookmark_ingest_requests;")"
if ! [[ "$count" =~ ^[0-9]+$ ]] || (( count < 1 )); then
  echo "::error::No request-id ledger entries from API test"
  exit 1
fi
before="$(snapshot)"
if [[ -z "$before" || "$before" == "|"* ]]; then
  echo "::error::Legacy bookmark missing after upgrade"
  exit 1
fi
echo "Restarting disposable Compose stack WITHOUT deleting its named volume"
"${compose[@]}" down --remove-orphans
"${compose[@]}" up -d --no-build
# Reapply migration to the same reused volume; do not drop any table.
"${compose[@]}" run --rm --no-deps migrate
after="$(snapshot)"
if [[ "$before" != "$after" ]]; then
  echo "::error::Legacy ID/bookmark count/request-ledger count changed"
  echo "before=$before"
  echo "after=$after"
  exit 1
fi
echo "PASS: bookmark data and request-id ledger preserved across restart and repeated migration."
