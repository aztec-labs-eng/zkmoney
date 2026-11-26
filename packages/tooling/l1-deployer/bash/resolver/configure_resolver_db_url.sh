#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo 'usage: configure_resolver_db_url FOUNDATION_OUTPUT_JSON' >&2
  exit 2
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
foundation=$(realpath "$1")

umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

node "$root/dist/cli.js" write_resolver_db_url "$foundation" "$scratch/db-url"

RESOLVER_DB_URL_FILE="$scratch/db-url" \
  bash "$root/bash/shared/seed_secrets.sh" \
  "$root/../../../iac/modules/oxide-periphery/resolver/env.json" "$foundation" --managed-by proxy-configuration \
  --require RESOLVER_DB_URL
