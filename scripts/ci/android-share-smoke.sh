#!/usr/bin/env bash
set -euo pipefail
PKG="com.example.aismartcollection"
APK="apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
URL="https://example.com/m0-share-smoke-$GITHUB_RUN_ID"
OUT="/tmp/m0-share-smoke"
mkdir -p "$OUT"
test -s "$APK"
adb wait-for-device
adb install -r "$APK"
adb shell am force-stop "$PKG" || true
echo "Sending native ACTION_SEND to $PKG"
adb shell am start -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "$URL" -p "$PKG"
sleep 15
adb exec-out screencap -p > "$OUT/after-share.png" || true
adb shell am force-stop "$PKG"
adb shell monkey -p "$PKG" 1
sleep 12
FOUND=0
for i in 1 2 3 4 5; do
  adb shell uiautomator dump /sdcard/m0-window.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/m0-window.xml > "$OUT/ui-$i.xml" || true
  if grep -Fq "$URL" "$OUT/ui-$i.xml"; then FOUND=1; break; fi
  adb shell input swipe 500 1700 500 550 500
  sleep 3
done
adb exec-out screencap -p > "$OUT/after-restart.png" || true
if [[ "$FOUND" != "1" ]]; then
  echo "::error::Shared URL not visible after app restart. Inspect failure evidence."
  exit 1
fi
echo "PASS: system shared URL survived app restart and appeared in collection UI."
