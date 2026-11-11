#!/usr/bin/env bash
# Writes .test_patterns.yml, the file CI3 reads, from .test_patterns/: header.yml, then each entry under tests/.
# An entry has a file of its own, so two PRs that each add or remove one do not conflict.
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob
# Written whole, then moved: the Makefile's targets run this at once.
tmp=$(mktemp .test_patterns.yml.XXXXXX)
# awk ends each file with a newline, so an entry never runs into the next.
awk 1 .test_patterns/header.yml .test_patterns/tests/*.yml > "$tmp"
mv "$tmp" .test_patterns.yml
