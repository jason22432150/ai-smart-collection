#!/usr/bin/env bash
set -Eeuo pipefail
APP="$(find "$RUNNER_TEMP/ios-derived-data/Build/Products/Debug-iphonesimulator" -maxdepth 1 -type d -name '*.app' -print -quit)"
if [[ -z "$APP" ]]; then
  echo "::error::iOS Simulator .app not found"
  exit 1
fi
UDID="$(xcrun simctl list devices available -j | python3 -c 'import json,sys; x=json.load(sys.stdin); d=[v for k,ls in x["devices"].items() if "iOS" in k for v in ls if v["name"].startswith("iPhone") and v.get("isAvailable",True)]; print(d[0]["udid"] if d else "")')"
if [[ -z "$UDID" ]]; then
  echo "::error::No available iPhone Simulator runtime on macOS runner"
  xcrun simctl list devices available
  exit 1
fi
BUNDLE_ID="$(python3 -c 'import plistlib,sys; print(plistlib.load(open(sys.argv[1],"rb"))["CFBundleIdentifier"])' "$APP/Info.plist")"
echo "Booting iPhone Simulator $UDID"
xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" -b
echo "Installing compiled .app $BUNDLE_ID"
xcrun simctl install "$UDID" "$APP"
echo "Launching installed iOS Simulator app"
xcrun simctl launch "$UDID" "$BUNDLE_ID"
sleep 8
xcrun simctl io "$UDID" screenshot "$RUNNER_TEMP/ios-simulator-launch.png"
test -s "$RUNNER_TEMP/ios-simulator-launch.png"
echo "PASS: App installs and launches in iPhone Simulator; launch screenshot captured."
echo "This is not a real iPhone Sharesheet or SQLite end-to-end acceptance test."
