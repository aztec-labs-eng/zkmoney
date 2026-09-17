#!/usr/bin/env bash
# Runs the campaign facts deployment helpers on Node's built-in TypeScript support, so a CI job or
# a local deploy needs no workspace install. Needs Node >= 22.13.0, the campaign package's floor;
# the repo-wide Node 20 floor cannot run TypeScript and stops here with a clear message. The flag
# is explicit because 22.13-22.17 gate type stripping behind it.
#
# Usage: campaign-facts.sh adopt <staging|prod>
#          PLAN_ONLY=true refuses a schedule that state does not own yet.
#        campaign-facts.sh ready <staging|prod> [--expected-sha <digest>]
#          Dry-run readiness; appends code_sha256 to GITHUB_OUTPUT when set.
#        campaign-facts.sh verify <staging|prod> --expected-sha <digest>
#          The enabled schedule and the worker's execution contract, after activation.
#        campaign-facts.sh paused <staging|prod>
#          Confirms from Scheduler that the managed schedule is DISABLED, after a failed activation.
#        campaign-facts.sh test
#          node --test over campaign-facts*.test.mts.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

version="$(node --version)"
IFS=. read -r major minor _ <<< "${version#v}"
if (( major < 22 || (major == 22 && minor < 13) )); then
  echo "campaign facts helpers need Node >= 22.13.0 for built-in TypeScript; found ${version}" >&2
  exit 1
fi

if [ "${1:-}" = test ]; then
  exec node --experimental-strip-types --test "${here}"/campaign-facts*.test.mts
fi
exec node --experimental-strip-types "${here}/campaign-facts.mts" "$@"
