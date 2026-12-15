#!/usr/bin/env bash
# Runs the probe in each mode on the phone that adb reaches: 20 s in front, OFF_SECONDS away, then
# 20 s in front again. Prints each run's summary, and keeps the whole log in out/probe.log.
# The app leaves by the power button, or by Home with LEAVE=home.
set -euo pipefail
cd "$(dirname "$0")"
PKG=money.zk.screenoff
OFF_SECONDS=${OFF_SECONDS:-300}
MODES=${MODES:-none lock service both}
LEAVE=${LEAVE:-sleep}
KEY=KEYCODE_SLEEP
[ "$LEAVE" = home ] && KEY=KEYCODE_HOME

adb install -r build/outputs/apk/debug/screen-off-proving-debug.apk >/dev/null
adb shell run-as $PKG rm -f files/probe.log
# Android treats a phone on its cable as charging, which never dozes: tell it the cable is out.
adb shell dumpsys battery unplug
trap 'adb shell dumpsys battery reset' EXIT

for mode in $MODES; do
  echo "$(date +%T) $mode"
  adb shell am force-stop $PKG
  adb shell input keyevent KEYCODE_WAKEUP
  adb shell am start -W -n $PKG/.ProbeActivity --es mode "$mode" >/dev/null
  sleep 20
  adb shell input keyevent $KEY
  sleep "$OFF_SECONDS"
  adb shell input keyevent KEYCODE_WAKEUP
  adb shell am start -W -n $PKG/.ProbeActivity >/dev/null
  sleep 20
  adb shell am start -n $PKG/.ProbeActivity --es mode stop >/dev/null
  sleep 2
done

mkdir -p out
adb shell run-as $PKG cat files/probe.log > out/probe.log
grep summary out/probe.log
