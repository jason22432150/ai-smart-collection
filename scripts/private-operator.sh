#!/usr/bin/env bash
# Operate only an already-running default private Compose project. No start,
# migrations, cleanup or fallback to the development stack.
set -euo pipefail
cd "$(dirname "$0")/.."
env_file="$PWD/.env.private"
if [[ ! -f "$env_file" ]]; then
  echo 'Private configuration .env.private not found' >&2
  exit 2
fi
export PRIVATE_ENV_FILE="$env_file"
exec docker compose --project-name ai-smart-collection-private --env-file "$env_file" -f infra/compose.private.yaml exec -T -e AUTH_OPERATOR_LOCAL=1 -e AUTH_OPERATOR_PRIVATE=1 api node apps/api/dist/auth-operator.cjs "$@"
