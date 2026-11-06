#!/usr/bin/env bash
# Runs the pinned vendir (https://carvel.dev/vendir) from the repository root.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=0.46.3
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    ASSET=vendir-darwin-arm64
    SHA256=52b3c224329c11f7189847fc9687a7e9f319626f893dd9a8bcc3704dbc89cc25 ;;
  Darwin-x86_64)
    ASSET=vendir-darwin-amd64
    SHA256=39b1025eb03142790d5b8d262edd1c9dd5987ae97a81d0c5c4affb13850caccb ;;
  Linux-x86_64)
    ASSET=vendir-linux-amd64
    SHA256=5af8823ecc67b3ce2359bb0b70e72a5dbd765135722ca0ff42c16bc4d7409847 ;;
  Linux-aarch64)
    ASSET=vendir-linux-arm64
    SHA256=821a9da837a017270743597a2e9b796d2d256385ad85450d6c5d89f05dd5aac9 ;;
  *) echo "vendir: no pinned binary for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

BIN="$HOME/.cache/obsidion-wallet/vendir/$VERSION/$ASSET"
tmp=
# vendir stages each fetch in .vendir-tmp*, which can hold git credentials. The signal traps make an
# interrupted run exit, and so clean up, only after vendir has stopped.
trap 'rm -rf .vendir-tmp* ${tmp:+"$tmp"}' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [ ! -x "$BIN" ]; then
  mkdir -p "$(dirname "$BIN")"
  tmp=$(mktemp "$BIN.XXXXXX")
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -o "$tmp" \
    "https://github.com/carvel-dev/vendir/releases/download/v$VERSION/$ASSET"
  actual=$( (sha256sum "$tmp" 2>/dev/null || shasum -a 256 "$tmp") | cut -d' ' -f1)
  if [ "$actual" != "$SHA256" ]; then
    echo "vendir: $ASSET has sha256 $actual, expected $SHA256" >&2
    exit 1
  fi
  chmod +x "$tmp"
  mv "$tmp" "$BIN"
fi

"$BIN" "$@"
