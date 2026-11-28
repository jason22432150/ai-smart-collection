#!/usr/bin/env bash
set -euo pipefail

PKG="com.example.aismartcollection"
APK="apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
URL="https://example.com/m0-share-smoke-${GITHUB_RUN_ID:-local}"
OUT="/tmp/m0-share-smoke"
mkdir -p "$OUT"
test -s "$APK"

# A slow emulator may show a Pixel Launcher ANR system dialog over a
# correctly functioning app. Detect only that dialog, then close the
# unresponsive *launcher* (not our app) before examining UI state.
dismiss_launcher_anr() {
  local xml="$1" coords
  if ! grep -Fq "Pixel Launcher isn't responding" "$xml"; then
    return 1
  fi
  coords="$(python3 - "$xml" <<'PY'
import re
import sys
import xml.etree.ElementTree as ET
root=ET.parse(sys.argv[1]).getroot()
for node in root.iter("node"):
    if node.attrib.get("text")=="Close app":
        points=[int(value) for value in re.findall(r"\d+",node.attrib.get("bounds",""))]
        if len(points)==4:
            print((points[0]+points[2])//2,(points[1]+points[3])//2)
            break
PY
)"
  if [[ -z "$coords" ]]; then
    echo "::warning::Launcher ANR detected, but its Close app control was not found"
    return 1
  fi
  echo "Dismissing Pixel Launcher ANR (system emulator instability, not app error)"
  read -r x y <<< "$coords"
  adb shell input tap "$x" "$y"
  sleep 4
  return 0
}

capture_ui() {
  local output="$1"
  adb shell uiautomator dump /sdcard/m0-window.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/m0-window.xml > "$output" || true
}

adb wait-for-device
adb install -r "$APK"
adb shell am force-stop "$PKG" || true
echo "Sending native ACTION_SEND to $PKG"
adb shell am start -W -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT "$URL" -p "$PKG"
sleep 15
adb exec-out screencap -p > "$OUT/after-share.png" || true

# Restart the target app explicitly, avoiding a dependency on Pixel Launcher.
adb shell am force-stop "$PKG"
adb shell am start -W -n "$PKG/.MainActivity"
sleep 12

FOUND=0
for i in 1 2 3 4 5 6 7 8; do
  xml="$OUT/ui-$i.xml"
  capture_ui "$xml"
  if grep -Fq "$URL" "$xml"; then
    FOUND=1
    break
  fi
  if dismiss_launcher_anr "$xml"; then
    continue
  fi
  adb shell input swipe 500 1700 500 550 450
  sleep 3
done
adb exec-out screencap -p > "$OUT/after-restart.png" || true
if [[ "$FOUND" != 1 ]]; then
  echo "::error::Shared URL not visible after app restart. See UI XML and screenshots."
  exit 1
fi
echo "PASS: system-shared URL remained visible after force-stop/relaunch."
echo "NOTE: Emulator smoke only, NOT full Android/iPhone real-device acceptance."
