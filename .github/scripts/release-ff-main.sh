#!/usr/bin/env bash
# Fast-forward main onto a validated rc commit. FF-only by design: a diverged main means
# someone pushed around the promotion path, and healing it is a deliberate admin reset.
#
# Usage: RC_COMMIT=<sha> release-ff-main.sh

set -euo pipefail

: "${RC_COMMIT:?RC_COMMIT must be set}"

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"

if ! git merge --ff-only "${RC_COMMIT}"; then
  echo "::error::main cannot fast-forward to ${RC_COMMIT} — it has diverged from next"
  echo "Commits on main not behind it:"
  git log --oneline "${RC_COMMIT}..origin/main" || true
  echo "Heal with a manual admin reset (iac/docs/ci-and-release-strategy.md, Baseline reset), then re-run."
  exit 1
fi

git push origin main
