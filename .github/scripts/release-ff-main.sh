#!/usr/bin/env bash
# Fast-forward main to the tip of next, operating on origin refs so it runs from any checkout.
# FF-only by design: a diverged main is healed by a deliberate admin reset by a main-ruleset bypasser.

set -euo pipefail

git fetch origin next
NEXT_TIP=$(git rev-parse FETCH_HEAD)
git fetch origin main
MAIN_TIP=$(git rev-parse FETCH_HEAD)

if ! git merge-base --is-ancestor "${MAIN_TIP}" "${NEXT_TIP}"; then
  echo "::error::main cannot fast-forward to next's tip (${NEXT_TIP}) — main has diverged"
  echo "Commits on main not on next:"
  git log --oneline "${NEXT_TIP}..${MAIN_TIP}" || true
  echo "Heal with a manual admin reset by a main-ruleset bypasser, then re-run."
  exit 1
fi

git push origin "${NEXT_TIP}:refs/heads/main"
