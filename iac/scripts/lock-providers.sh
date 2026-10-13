#!/usr/bin/env bash
# Regenerates the committed provider locks — one .terraform.lock.hcl per root, pinning each
# provider's version and the checksums of its release packages. Every init elsewhere passes
# -lockfile=readonly, so this script is the only thing that can move a provider version: a
# malicious release published inside `~> 6.0` cannot be picked up silently.
#
# Usage (from anywhere in the repo):
#   iac/scripts/lock-providers.sh            # re-record checksums, keep the pinned versions
#   iac/scripts/lock-providers.sh --upgrade  # move to the newest versions the constraints allow
#
# Needs the registry, not AWS credentials. Commit whatever it writes.

set -euo pipefail

# Every root that runs `terraform init` — tf-check.sh validates all but accounts/prod, whose private
# Sentinel module CI cannot clone; locking it here needs git read access to chainalert-sentinel.
ROOTS=(zkmoney-app launch-campaign accounts/dev accounts/staging accounts/prod)

# The zh: checksums come from the registry's signed SHA256SUMS and cover every platform, so one
# -platform would already verify anywhere. darwin_arm64 is here only so an operator's own init
# finds its h1: recorded and leaves the tracked lock alone.
PLATFORMS=(-platform=linux_amd64 -platform=darwin_arm64)

UPGRADE=
case "${1:-}" in
  "") ;;
  --upgrade) UPGRADE=-upgrade ;;
  *)
    echo "usage: lock-providers.sh [--upgrade]" >&2
    exit 1
    ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRATCH="${TMPDIR:-/tmp}/obsidion-tflock"

# Five roots on one provider is ~4GB of identical downloads otherwise. Only the init below reads
# the cache; `providers lock` still goes to the registry, which is what makes its checksums
# authoritative.
export TF_PLUGIN_CACHE_DIR="${SCRATCH}/plugin-cache"
mkdir -p "${TF_PLUGIN_CACHE_DIR}"

for root in "${ROOTS[@]}"; do
  echo "== iac/${root}"
  (
    cd "${REPO_ROOT}/iac/${root}"
    # The lock can only see a child module's provider requirements once the module is on disk;
    # -backend=false keeps that credential-free. The scratch TF_DATA_DIR leaves the per-env dirs
    # operators keep initialized (tf.sh) alone.
    export TF_DATA_DIR="${SCRATCH}/${root//\//-}"
    # shellcheck disable=SC2086 # one flag or nothing
    terraform init -backend=false -input=false $UPGRADE > /dev/null
    terraform providers lock "${PLATFORMS[@]}"
  )
done
