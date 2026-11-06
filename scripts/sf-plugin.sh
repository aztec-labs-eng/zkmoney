#!/usr/bin/env bash
# Vendors the sf Claude Code plugin and loads it in this repository's Claude Code sessions:
# docs/conventions/vendored-claude-plugins.md.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'EOF'
Usage: scripts/sf-plugin.sh sync               restore the pinned copy and load it in Claude Code
       scripts/sf-plugin.sh update [version]   pin release sf--v<version>, the latest when omitted
EOF
  exit 2
}

REPO=https://github.com/aztec-labs-eng/skills.git
MARKETPLACE=vendor/claude-plugins
PLUGIN=$MARKETPLACE/plugins/sf
HERE=$(pwd -P)

manifest_version() {
  node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' \
    "$1/$PLUGIN/.claude-plugin/plugin.json"
}

validate() {
  local path out
  [ "$1" = "$validated" ] && return
  for path in "$1/$PLUGIN" "$1/$MARKETPLACE"; do
    out=$(claude plugin validate "$path" 2>&1) || { echo "$out" >&2; return 1; }
  done
  validated=$1
}

# Puts back the previous pin and copy when update exits early.
# shellcheck disable=SC2317 # run by update's EXIT trap
restore_pin() {
  trap '' HUP INT TERM
  cp "$backup/vendir.yml" "$backup/vendir.lock.yml" .
  rm -rf "$PLUGIN"
  cp -a "$backup/${PLUGIN##*/}" "$PLUGIN"
  rm -rf "$backup"
  echo "sf: the pin is unchanged" >&2
}

update() {
  local tags version got
  if ! command -v claude >/dev/null; then
    echo "sf: sf:update validates the release with claude, which is not on PATH" >&2
    exit 1
  fi
  tags=$(git ls-remote --tags --refs --sort=v:refname "$REPO" 'sf--v*' |
    sed -n 's|.*refs/tags/sf--v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p')
  version=${1:-$(tail -n1 <<<"$tags")}
  if ! [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || ! grep -qxF "$version" <<<"$tags"; then
    echo "sf: $REPO has no release tag sf--v$version" >&2
    exit 1
  fi
  backup=$(mktemp -d)
  cp -a vendir.yml vendir.lock.yml "$PLUGIN" "$backup/"
  trap restore_pin EXIT
  sed "s|ref: sf--v.*|ref: sf--v$version|" "$backup/vendir.yml" >vendir.yml
  scripts/vendir.sh sync --directory "$PLUGIN" >/dev/null
  got=$(manifest_version "$HERE")
  if [ "$got" != "$version" ]; then
    echo "sf: sf--v$version carries plugin.json version $got" >&2
    exit 1
  fi
  validate "$HERE"
  trap - EXIT
  rm -rf "$backup"
}

load() {
  local main previous enabled id
  if ! command -v claude >/dev/null; then
    echo "sf: claude is not on PATH, so sf was not loaded into Claude Code" >&2
    return
  fi
  # Claude Code resolves the committed marketplace path against the main checkout.
  main=$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)
  [ "$(git -C "$main" rev-parse --is-inside-work-tree 2>/dev/null)" = true ] || main=$HERE
  if [ ! -f "$main/$MARKETPLACE/.claude-plugin/marketplace.json" ]; then
    echo "sf: $main has no $MARKETPLACE; update that checkout, then run pnpm sf:sync again" >&2
    status=1
    return
  fi
  validate "$main"
  previous=$(claude plugin marketplace list --json | node -e '
    const m = JSON.parse(require("fs").readFileSync(0, "utf8"))
    console.log(m.find((e) => e.name === "obsidion-wallet")?.installLocation ?? "")')
  if [ -n "$previous" ] && [ "$previous" != "$main/$MARKETPLACE" ]; then
    echo "sf: the obsidion-wallet marketplace moves from $previous to $main/$MARKETPLACE"
  fi
  claude plugin marketplace add "$main/$MARKETPLACE" >/dev/null
  claude plugin install sf@obsidion-wallet --scope local >/dev/null
  # The list holds one record per install, so an id can repeat.
  enabled=$(claude plugin list --json | node -e '
    const ids = JSON.parse(require("fs").readFileSync(0, "utf8"))
      .filter((p) => p.enabled && p.id.startsWith("sf@"))
      .map((p) => p.id)
    console.log([...new Set(ids)].join("\n"))')
  if ! grep -qx 'sf@obsidion-wallet' <<<"$enabled"; then
    echo "sf: sf@obsidion-wallet did not load; see claude plugin list" >&2
    exit 1
  fi
  # Another enabled plugin named sf would load beside the pinned one.
  while read -r id; do
    [ "$id" = sf@obsidion-wallet ] || claude plugin disable "$id" --scope local >/dev/null
  done <<<"$enabled"
  echo "sf $(manifest_version "$main") loads from $main/$PLUGIN" \
    "in new sessions, or after /reload-plugins."
  if ! diff -rq "$MARKETPLACE" "$main/$MARKETPLACE" >/dev/null; then
    echo "sf: $main/$MARKETPLACE differs from this checkout's copy;" \
      "try this one with claude --plugin-dir $PLUGIN" >&2
  fi
}

trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
status=0
validated=
case "${1:-}" in
  sync)
    if ! scripts/vendir.sh sync --locked >/dev/null; then
      echo "sf: could not restore $PLUGIN from vendir.lock.yml; loading it as it is" >&2
      status=1
    fi
    ;;
  update) update "${2:-}" ;;
  *) usage ;;
esac
load
changed=$(git status --porcelain -- vendir.yml vendir.lock.yml "$MARKETPLACE")
if [ -n "$changed" ]; then
  printf '%s\nCommit these changes.\n' "$changed"
fi
exit "$status"
