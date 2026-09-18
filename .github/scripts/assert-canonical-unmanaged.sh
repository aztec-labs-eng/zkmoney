#!/usr/bin/env bash
set -euo pipefail
error_file="$(mktemp)"
trap 'rm -f "$error_file"' EXIT
if aws s3api get-object --bucket "$1" --region "$2" --key releases/canonical-lock.json --expected-bucket-owner 482881544723 /dev/null >/dev/null 2>"$error_file"; then
  echo "Canonical staging is owned by saved releases. Use the desired deployment workflow." >&2
  exit 1
fi
if ! grep -q '(NoSuchKey)' "$error_file"; then
  echo "Cannot establish canonical publication ownership." >&2
  exit 1
fi
