#!/usr/bin/env bash
# Fast-forward main onto the tip of next. FF-only by design: a diverged main means someone pushed
# around the promotion path, and healing it is a deliberate admin reset by a main-ruleset bypasser.
#
# Usage: release-ff-main.sh (run on a checkout of main)

set -euo pipefail

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"

git fetch origin next
NEXT_TIP=$(git rev-parse FETCH_HEAD)

if ! git merge --ff-only "${NEXT_TIP}"; then
  echo "::error::main cannot fast-forward to next's tip (${NEXT_TIP}) — main has diverged"
  echo "Commits on main not on next:"
  git log --oneline "${NEXT_TIP}..HEAD" || true
  echo "Heal with a manual admin reset by a main-ruleset bypasser, then re-run."
  exit 1
fi

git push origin main
