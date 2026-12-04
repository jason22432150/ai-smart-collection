#!/usr/bin/env bash
# Run a one-shot operator container against an already-running private DB.
# No dependency startup, migrations, volume cleanup or development fallback.
set -euo pipefail
cd "$(dirname "$0")/.."
env_file="$PWD/.env.private"
if [[ ! -f "$env_file" ]]; then
  echo 'Private configuration .env.private not found' >&2
  exit 2
fi
export PRIVATE_ENV_FILE="$env_file"
exec docker compose --project-name ai-smart-collection-private --env-file "$env_file" -f infra/compose.private.yaml --profile auth-operator run --rm --no-deps --build -T auth-operator "$@"
