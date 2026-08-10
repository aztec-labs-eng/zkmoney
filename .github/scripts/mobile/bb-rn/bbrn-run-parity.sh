#!/usr/bin/env bash
# Launch bbrntester on a booted simulator and gate on the [BBRN_TESTER] markers it emits.
#
# Captures twice: a filtered os_log stream, which behaves predictably under Actions'
# non-interactive shell, plus --console-pty stdout as a bonus signal rather than a gate.
#
# Usage: UDID=… BUNDLE_ID=… bbrn-run-parity.sh

set -euo pipefail

: "${UDID:?UDID must be set}"
: "${BUNDLE_ID:?BUNDLE_ID must be set}"

OSLOG="${OSLOG:-/tmp/bbrn-oslog.log}"
STDOUT="${STDOUT:-/tmp/bbrn-stdout.log}"
LAUNCH_ATTEMPTS="${LAUNCH_ATTEMPTS:-3}"

LAUNCH_PID=""
OSLOG_PID=""

kill_captures() {
  if [ -n "${LAUNCH_PID}" ]; then kill "${LAUNCH_PID}" 2>/dev/null || true; fi
  if [ -n "${OSLOG_PID}" ]; then kill "${OSLOG_PID}" 2>/dev/null || true; fi
}

# Function form so the trap kills the PIDs from the latest retry, not the first.
trap kill_captures EXIT

dump_tail() {
  echo "--- oslog (last $1) ---"; tail -"$1" "${OSLOG}" || true
  echo "--- stdout (last $1) ---"; tail -"$1" "${STDOUT}" || true
}

# Most macos-15 simulator flakes are first-launch timing: native modules log, but the JS
# bundle never mounts the React tree, so START never fires. A cold relaunch clears it.
smoke_seen=0
for attempt in $(seq 1 "${LAUNCH_ATTEMPTS}"); do
  echo "Launch attempt ${attempt} of ${LAUNCH_ATTEMPTS}"

  # Truncate first: the os_log filter-announcement banner contains the literal
  # "[BBRN_TESTER]" predicate, so a stale capture would false-trigger the smoke gate.
  : > "${OSLOG}"; : > "${STDOUT}"

  kill_captures
  xcrun simctl terminate "${UDID}" "${BUNDLE_ID}" 2>/dev/null || true
  LAUNCH_PID=""; OSLOG_PID=""

  # Stream starts before launch, with ~2s to attach, so START isn't lost.
  xcrun simctl spawn "${UDID}" \
    log stream --level=debug \
    --predicate 'eventMessage CONTAINS "[BBRN_TESTER]"' \
    >> "${OSLOG}" 2>&1 &
  OSLOG_PID=$!
  sleep 2

  xcrun simctl launch --console-pty "${UDID}" "${BUNDLE_ID}" >> "${STDOUT}" 2>&1 &
  LAUNCH_PID=$!

  # Match a real marker, not a bare [BBRN_TESTER] substring — see the truncation note above.
  for _ in $(seq 1 24); do
    if grep -Eq '\[BBRN_TESTER\] (START|FAIL |ALL_TESTS_DONE)' "${OSLOG}" "${STDOUT}" 2>/dev/null; then
      smoke_seen=1
      break
    fi
    if ! kill -0 "${LAUNCH_PID}" 2>/dev/null; then
      echo "Launch attempt ${attempt}: simctl launch exited before START marker"
      break
    fi
    sleep 5
  done

  if [ "${smoke_seen}" = "1" ]; then
    echo "Launch attempt ${attempt} succeeded — [BBRN_TESTER] START observed"
    break
  fi

  echo "::warning::Launch attempt ${attempt} produced no [BBRN_TESTER] marker within 120s"
done

if [ "${smoke_seen}" != "1" ]; then
  echo "::error::All ${LAUNCH_ATTEMPTS} launch attempts failed to produce a [BBRN_TESTER] marker — capture pipeline broken or app wedged at JS-bundle start"
  dump_tail 100
  exit 1
fi

# Bail the moment either capture process dies: silently polling a stale log for 25 minutes
# is the worst failure mode this step has.
for _ in $(seq 1 300); do
  if grep -q "ALL_TESTS_DONE" "${OSLOG}" "${STDOUT}" 2>/dev/null; then break; fi
  if ! kill -0 "${LAUNCH_PID}" 2>/dev/null; then
    echo "::error::simctl launch exited before ALL_TESTS_DONE marker"
    break
  fi
  if ! kill -0 "${OSLOG_PID}" 2>/dev/null; then
    echo "::error::simctl spawn log stream exited before ALL_TESTS_DONE marker"
    break
  fi
  sleep 5
done

SUMMARY=$(grep -h "ALL_TESTS_DONE" "${OSLOG}" "${STDOUT}" | head -n 1 || true)
if [ -z "${SUMMARY}" ]; then
  echo "::error::Marker [BBRN_TESTER] ALL_TESTS_DONE never appeared"
  dump_tail 200
  exit 1
fi

echo "${SUMMARY}"
PASS=$(sed -n 's/.*pass=\([0-9]*\).*/\1/p' <<< "${SUMMARY}")
FAIL=$(sed -n 's/.*fail=\([0-9]*\).*/\1/p' <<< "${SUMMARY}")
TOTAL=$(sed -n 's/.*total=\([0-9]*\).*/\1/p' <<< "${SUMMARY}")

if [ "${TOTAL:-0}" -eq 0 ] || [ "${FAIL:-1}" -ne 0 ]; then
  echo "::error::bb-rn parity failed (pass=${PASS} fail=${FAIL} total=${TOTAL})"
  grep -h "\[BBRN_TESTER\] FAIL" "${OSLOG}" "${STDOUT}" || true
  exit 1
fi
