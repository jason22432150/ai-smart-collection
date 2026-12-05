#!/usr/bin/env bash
# SOURCE-04j-FIX1: bounded retry for dependency transport errors, not compile errors.
set -euo pipefail
case "${1:-}" in
  :app:assembleDebug|:app:assembleRelease) task="$1" ;;
  *) echo "Usage: $0 :app:assembleDebug|:app:assembleRelease" >&2; exit 2 ;;
esac
[[ $# -eq 1 && -x ./gradlew ]] || exit 2
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
for attempt in 1 2 3; do
  echo "Gradle $task attempt $attempt/3"
  set +e
  ./gradlew "$task" --no-daemon --console=plain 2>&1 | tee "$log"
  statuses=("${PIPESTATUS[@]}")
  set -e
  if (( statuses[1] != 0 )); then
    echo "::error::Gradle log capture failed"
    exit 1
  fi
  rc="${statuses[0]}"
  if (( rc == 0 )); then exit 0; fi
  if (( attempt == 3 )); then exit "$rc"; fi
  # Require both a dependency resolution error and a transient transport error.
  # Do not retry an explicit source/compiler diagnostic or a verification failure.
  if ! grep -Eqi 'Could not (download|resolve all files for configuration|resolve all artifacts for configuration|get resource)' "$log" ||
     ! grep -Eqi 'Received status code (429|502|503|504)( |$)|Read timed out|Connect timed out|Connection reset|Connection timed out' "$log" ||
     grep -Eqi '^e: |^error: |^FAILURE:.*verification|Dependency verification failed|checksum verification failed|Could not compile|Compilation error' "$log"; then
    exit "$rc"
  fi
  echo "::warning::Transient Gradle dependency transport failure; retrying without changing dependencies."
  sleep "$((attempt * 15))"
done
exit 1
