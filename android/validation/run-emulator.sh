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
# Wi-Fi is sufficient for this WebView test. Some API 36 images do not
# expose the optional phone service even after reporting boot complete.
adb shell svc wifi enable || true
adb shell svc data enable || true
adb shell settings put global private_dns_mode off
adb shell wm size 720x1600
adb shell wm density 280
adb install -r -g android/app/build/outputs/apk/release/app-release.apk
adb install -r android/app/build/outputs/apk/androidTest/release/app-release-androidTest.apk
timeout 450s adb shell am instrument -w -r com.nexus.binarysignals.test/com.nexus.binarysignals.ReleaseSmokeRunner | tee validation/instrumentation.txt
grep -q NEXUS_RELEASE_VALIDATED validation/instrumentation.txt

