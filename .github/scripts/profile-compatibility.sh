#!/usr/bin/env bash
# Usage: profile-compatibility.sh <profile.json> <profileId> <network> <prepare|runtime>
set -euo pipefail
cd "$(dirname "$0")/../.."
exec pnpm --filter @obsidion/backend --silent exec tsx scripts/profile-compatibility.ts "$@"
