#!/usr/bin/env python3
"""Static build validation for Expo Sharing iOS Simulator extension."""

from __future__ import annotations

import plistlib
import sys
from pathlib import Path


def check_app(app: Path) -> None:
    if not app.is_dir() or app.suffix != ".app":
        raise ValueError(f"Expected existing .app directory: {app}")

    app_info = plistlib.loads((app / "Info.plist").read_bytes())
    app_id = app_info.get("CFBundleIdentifier")
    if not isinstance(app_id, str) or not app_id:
        raise ValueError("Missing app bundle ID")

    extension = app / "PlugIns" / "expo-sharing-extension.appex"
    if not extension.is_dir():
        raise ValueError("Missing embedded expo-sharing-extension.appex")

    info = plistlib.loads((extension / "Info.plist").read_bytes())
    expected_id = app_id + ".expo-sharing-extension"
    if info.get("CFBundleIdentifier") != expected_id:
        raise ValueError("Unexpected extension bundle ID")

    executable = info.get("CFBundleExecutable")
    if not isinstance(executable, str) or not executable or not (extension / executable).is_file():
        raise ValueError("Compiled Share Extension executable not found")

    native_extension = info.get("NSExtension")
    if not isinstance(native_extension, dict) or native_extension.get("NSExtensionPointIdentifier") != "com.apple.share-services":
        raise ValueError("Missing Apple share-services extension point")

    attributes = native_extension.get("NSExtensionAttributes", {})
    rules = attributes.get("NSExtensionActivationRule") if isinstance(attributes, dict) else None
    if not isinstance(rules, dict) or rules.get("NSExtensionActivationSupportsText") is not True:
        raise ValueError("Share Extension missing text activation rule")

    for key in ("NSExtensionActivationSupportsWebURLWithMaxCount", "NSExtensionActivationSupportsImageWithMaxCount"):
        value = rules.get(key)
        if type(value) is not int or value < 1:
            raise ValueError(f"Missing activation rule: {key}")

    print(f"PASS: {expected_id} embedded; incoming text, web URLs and images declared.")
    print("Static verification only. Physical-device Sharesheet delivery remains untested.")


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: verify_ios_share_extension.py App.app", file=sys.stderr)
        return 2
    try:
        check_app(Path(sys.argv[1]))
    except (OSError, ValueError, plistlib.InvalidFileException, TypeError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
