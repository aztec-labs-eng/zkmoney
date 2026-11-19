#!/usr/bin/env bash
# App Clip spike (capy/app-clip-spike, AZT-276): measures one built .app.
# usage: measure.sh <label> <path/to/X.app> <out.json>
# Uncompressed = the sum of the bundle's file sizes in bytes (apparent size; symlinks not followed).
# Allocated = du -sk of the bundle, in KiB. Zipped = `zip -qry -9` of the bundle, in bytes.
# AppClips/ (an embedded clip) is measured on its own and left out of the parent's "without clips" figure.
set -euo pipefail
LABEL=${1:?label}; APP=${2:?app}; OUT=${3:?out.json}
[ -d "$APP" ] || { echo "No bundle at $APP" >&2; exit 1; }
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

bytes() { find "$1" -type f -print0 | xargs -0 stat -f%z 2>/dev/null | awk '{s+=$1} END {print s+0}'; }
zipped() {
  local dir base
  dir=$(cd "$(dirname "$1")" && pwd); base=$(basename "$1")
  rm -f "$TMP/z.zip"
  (cd "$dir" && zip -qry -9 "$TMP/z.zip" "$base")
  stat -f%z "$TMP/z.zip"
}
entry() { printf '{"path":"%s","bytes":%s,"zipped":%s}' "$1" "$(bytes "$APP/$1")" "$(zipped "$APP/$1")"; }

total=$(bytes "$APP"); total_zip=$(zipped "$APP"); alloc=$(du -sk "$APP" | cut -f1)
clips=0; clips_zip=0
if [ -d "$APP/AppClips" ]; then clips=$(bytes "$APP/AppClips"); clips_zip=$(zipped "$APP/AppClips"); fi

# Each top-level entry, then each framework, then the page's own files by kind.
parts=()
while IFS= read -r -d '' p; do parts+=("$(entry "${p#$APP/}")"); done < <(find "$APP" -mindepth 1 -maxdepth 1 -print0 | sort -z)
if [ -d "$APP/Frameworks" ]; then
  while IFS= read -r -d '' p; do parts+=("$(entry "${p#$APP/}")"); done < <(find "$APP/Frameworks" -mindepth 1 -maxdepth 1 -print0 | sort -z)
fi
exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Info.plist")
linked=$(otool -L "$APP/$exe" | tail -n +2 | awk '{print $1}' | grep -v '^/usr/lib\|^/System' | tr '\n' ' ' || true)
page_files=0
[ -d "$APP/engine-page" ] && page_files=$(find "$APP/engine-page" -type f | wc -l | tr -d ' ')

{
  printf '{"label":"%s","app":"%s","commit":"%s","xcode":"%s","macos":"%s",' \
    "$LABEL" "$APP" "$(git rev-parse HEAD)" "$(xcodebuild -version | tr '\n' ' ' | sed 's/ *$//')" "$(sw_vers -productVersion)"
  printf '"bytes":%s,"zipped":%s,"allocatedKiB":%s,"appClipsBytes":%s,"appClipsZipped":%s,' "$total" "$total_zip" "$alloc" "$clips" "$clips_zip"
  printf '"bytesWithoutClips":%s,"enginePageFiles":%s,"executable":"%s","executableArchs":"%s","linkedNonSystem":"%s","entries":[%s]}\n' \
    "$((total - clips))" "$page_files" "$exe" "$(lipo -archs "$APP/$exe")" "$linked" "$(IFS=,; echo "${parts[*]}")"
} > "$OUT"
echo "$LABEL: $total bytes, $total_zip zipped, $alloc KiB allocated ($clips bytes in AppClips) -> $OUT"
