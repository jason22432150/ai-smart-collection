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
# Compose shell variables outrank --env-file, including the activation origin.
# Match the deployment CLI: no shell overrides, remote contexts or extra files.
exec env -i PATH="$PATH" HOME="$HOME" PRIVATE_ENV_FILE="$env_file" \
  docker --host unix:///var/run/docker.sock compose --project-name ai-smart-collection-private --env-file "$env_file" -f infra/compose.private.yaml --profile auth-operator run --rm --no-deps --build -T auth-operator "$@"
