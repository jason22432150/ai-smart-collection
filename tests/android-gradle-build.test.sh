#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$root/scripts/ci/android-gradle-build.sh"
d="$(mktemp -d)"
trap 'rm -rf "$d"' EXIT
cd "$d"
mkdir bin
cat > bin/sleep <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> delays
SH
cat > gradlew <<'SH'
#!/usr/bin/env bash
set -eu
[[ "$*" = ':app:assembleDebug --no-daemon --console=plain' || "$*" = ':app:assembleRelease --no-daemon --console=plain' ]]
n="$(cat attempts)"
n=$((n+1)); echo "$n" > attempts
case "$SCENARIO" in
 immediate) exit 0 ;;
 recover) if (( n == 2 )); then exit 0; fi ;;
 persistent) ;;
 compiler) echo 'e: Example.kt:1: Unresolved reference'; exit 7 ;;
 mixed) echo 'e: Example.kt:1: Unresolved reference' ;;
 checksum) echo 'Dependency verification failed' ;;
 forbidden) echo 'Could not download dependency'; echo 'Received status code 403 from server'; exit 7 ;;
 unknown) echo 'Gradle task failed'; exit 7 ;;
esac
echo 'Could not download kotlin-compiler-embeddable-2.2.0.jar'
echo 'Received status code 504 from server: Gateway Time-out'
exit 7
SH
chmod +x bin/sleep gradlew
export PATH="$d/bin:$PATH"
case_run(){
  local scenario="$1" expected_rc="$2" expected_attempts="$3" expected_delays="$4" task="${5:-:app:assembleDebug}"
  echo 0 > attempts; : > delays
  local rc=0
  SCENARIO="$scenario" bash "$script" "$task" > output 2>&1 || rc=$?
  if [[ "$rc" != "$expected_rc" || "$(cat attempts)" != "$expected_attempts" || "$(paste -sd, delays)" != "$expected_delays" ]]; then
    cat output
    echo "Unexpected result: $scenario rc=$rc attempts=$(cat attempts) delays=$(paste -sd, delays)" >&2
    exit 1
  fi
}
case_run immediate 0 1 ''
case_run recover 0 2 '15'
case_run persistent 7 3 '15,30'
case_run compiler 7 1 ''
case_run mixed 7 1 ''
case_run checksum 7 1 ''
case_run forbidden 7 1 ''
case_run unknown 7 1 ''
case_run recover 0 2 '15' :app:assembleRelease
case_run immediate 2 0 '' :app:unknown
echo 'SOURCE-04j-FIX1 Gradle retry policy PASS'
