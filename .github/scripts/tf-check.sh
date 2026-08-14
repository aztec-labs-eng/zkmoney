#!/usr/bin/env bash
# fmt the whole iac tree, then init + validate each root (both accounts roots + the two flagged
# deployment roots).
# `-recursive` is load-bearing:
# `fmt -check .` inside a root does not descend into ../../modules, so without it the shared
# modules are format-checked by nothing. Validate needs no such sweep — a root's validate
# reports errors inside the modules it references.
#
# No credentials: `-backend=false` keeps init off S3 and validate reads nothing remote.
#
# Usage: tf-check.sh          (from the repo root)

set -euo pipefail

terraform fmt -check -diff -recursive iac/

# The $1 and $d below belong to the shell xargs spawns, not this one.
# shellcheck disable=SC2016
find iac/accounts iac/deployment iac/desktop-deployment -name '*.tf' -not -path '*/.terraform*' -exec dirname {} \; | sort -u |
  xargs -P 4 -I{} bash -c '
    d="$1"
    if out=$( (cd "$d" && terraform init -backend=false -input=false && terraform validate) 2>&1 ); then
      echo "ok  $d"
    else
      printf "::error title=terraform check failed::%s\n%s\n" "$d" "$out"
      exit 1
    fi
  ' _ {}
