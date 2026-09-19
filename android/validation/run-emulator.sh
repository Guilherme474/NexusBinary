#!/usr/bin/env bash
set -euo pipefail
mkdir -p validation
collect_evidence() {
  status=$?
  timeout 15s adb pull /sdcard/Android/data/com.nexus.binarysignals/files/validation/. validation/ || true
  timeout 15s adb logcat -d > validation/emulator.log || true
  timeout 10s adb shell uiautomator dump /sdcard/window.xml >/dev/null 2>&1 || true
  timeout 10s adb pull /sdcard/window.xml validation/window.xml >/dev/null 2>&1 || true
  timeout 10s adb exec-out screencap -p > validation/final-screen.png || true
  exit "$status"
}
trap collect_evidence EXIT
adb shell getprop ro.build.tags > validation/emulator-build-tags.txt
gradle -p android :app:connectedReleaseAndroidTest --stacktrace
