#!/usr/bin/env bash
# Shared by deployctl's entrypoints. Sourcing it moves the shell to the repository root.
#
# Usage: source lib/common.sh

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "${DEPLOYCTL}/../../.." && pwd)"
cd "${REPO_ROOT}" || exit 1

die() { echo "deployctl: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "required tool not found: $1"; }
phase() { printf '\n=== %s ===\n' "$*"; }
# Prints the calling script's header comment.
usage() { sed -n '2,/^$/s/^# \{0,1\}//p' "$0"; }

# The first load in a run keeps the caller's NODE_URL and V5_ARCHIVE_NODE_URL as the playground
# secret overrides; loading a playground target replaces both variables with the target's values.
load_target() {
  export PLYG_NODE_OVERRIDE="${PLYG_NODE_OVERRIDE-${NODE_URL:-}}"
  export PLYG_ARCHIVE_NODE_OVERRIDE="${PLYG_ARCHIVE_NODE_OVERRIDE-${V5_ARCHIVE_NODE_URL:-}}"
  source "${DEPLOYCTL}/lib/target/load_target_env.sh" "$1"
}

# The ambient AWS credentials must belong to the loaded target's account.
check_aws_account() {
  need jq
  need aws
  local expected actual
  expected="$(jq -r .awsAccountId "${TARGET_FILE}")"
  actual="$(aws sts get-caller-identity --query Account --output text)" ||
    die "no usable AWS credentials in the ambient chain"
  [ "${actual}" = "${expected}" ] ||
    die "credentials belong to account ${actual}, not ${TARGET}'s account ${expected}"
}

require_clean_worktree() {
  git diff --quiet && git diff --cached --quiet ||
    die "tracked worktree changes present; check out and deploy the exact commit you intend to deploy"
}
