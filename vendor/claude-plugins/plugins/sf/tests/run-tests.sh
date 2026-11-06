#!/bin/sh
# Run the sf deterministic test suite with Node's built-in test runner
# (Node 18+). Usage: tests/run-tests.sh [node-test-args]
set -eu

dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "node is required to run the tests" >&2
  exit 1
fi

exec node --test "$@" \
  "$dir/merge-requirements.test.js" \
  "$dir/pr-feedback-request.test.js" \
  "$dir/pr-visuals.test.js" \
  "$dir/review-snapshot.test.js" \
  "$dir/skill-usage.test.js" \
  "$dir/triage.test.js" \
  "$dir/version.test.js"
