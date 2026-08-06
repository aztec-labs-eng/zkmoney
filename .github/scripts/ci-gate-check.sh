#!/usr/bin/env bash
# Fail the CI gate if any sub-workflow failed. Reads "job result" lines on stdin;
# `skipped` passes, because a change outside a suite's domain never runs it.
#
# Usage: ci-gate-check.sh <<<"$RESULTS"

set -euo pipefail

results=$(cat)
echo "${results}"

failed=$(awk '$2 == "failure" || $2 == "cancelled" { printf "%s (%s), ", $1, $2 }' <<<"${results}")
if [ -n "${failed}" ]; then
  echo "::error::CI failed: ${failed%, }"
  exit 1
fi
