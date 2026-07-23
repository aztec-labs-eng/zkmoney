#!/usr/bin/env bash
# Theme drift detector for the SwiftUI native UI surface.
#
# Fails when a change introduces:
#   1. A raw migrated hex literal outside Theme/AppTheme.swift
#   2. A Color.(white|black).opacity(...) literal outside Theme/
#   3. A .font(.system(...)) or `font: .system(...)` argument outside Theme/ that is not exempted
#      in packages/mobile/wallet-mobile/modules/native-ui/ios/Theme/EXEMPT_FONT_SITES.md
#
# Usage:
#   MODE=diff BASE_REF=origin/main scripts/check-theme-drift.sh   # default; checks only added lines
#   MODE=all  scripts/check-theme-drift.sh                        # whole-file scan (post-migration)
#
# Exits 0 on clean, 1 on violations.
# See docs/plans/2026-04-27-002-refactor-swift-theme-tokens-typography-plan.md (Unit 1).

set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NATIVE_UI_REL="packages/mobile/wallet-mobile/modules/native-ui/ios"
THEME_REL="$NATIVE_UI_REL/Theme"
APPTHEME_REL="$THEME_REL/AppTheme.swift"
EXEMPT_FILE_REL="$THEME_REL/EXEMPT_FONT_SITES.md"

# Migrated hex literals — every entry must have a corresponding AppTheme token.
# Match only `Color(hex: "#XXXXXX")` constructions; comments and string literals are
# fine.
HEX_RE='Color\(hex:[[:space:]]*"#(BFC2D7|C2BFBF|A000FF|0099FF|FDFDFD|EED04E|56E79D|FE708B|E6657E|070707|070908|181818)"'

# Inline opacity — only the canonical divider value 0.08. Other opacities
# (0.03, 0.1, 0.2, etc.) are deliberate one-offs (e.g. submitting-button
# backgrounds, glass overlays) that intentionally fall outside the token system.
# The two `Color.white.opacity(0.1)` sites currently used as dividers in
# ContactConfirmationSheet and PaymentLinkConfirmSheet are migrated to
# AppTheme.divider manually as part of the Payments Phase-2 batch.
OPACITY_RE='Color\.(white|black)\.opacity\(0\.08\)'

# Matches both the modifier form `.font(.system(` and the parameter form `font: .system(`.
FONT_RE='\.font\(\.system\(|font:[[:space:]]*\.system\('

MODE="${MODE:-diff}"
BASE_REF="${BASE_REF:-origin/main}"

cd "$ROOT"

if [ ! -d "$NATIVE_UI_REL" ]; then
  echo "Native UI directory not found at $NATIVE_UI_REL — skipping theme-drift check."
  exit 0
fi

violations=0

is_in_theme_dir() {
  case "$1" in
    "$THEME_REL"/*) return 0 ;;
    *) return 1 ;;
  esac
}

is_exempt_font_site() {
  [ ! -f "$EXEMPT_FILE_REL" ] && return 1
  grep -qF -- "$1:$2" "$EXEMPT_FILE_REL"
}

report() {
  local file="$1" lineno="$2" kind="$3" content="$4"
  echo "::error file=$file,line=$lineno::theme-drift: $kind"
  echo "  $file:$lineno: ${content## }"
  violations=$((violations + 1))
}

check_line() {
  local file="$1" lineno="$2" content="$3"

  if [ "$file" != "$APPTHEME_REL" ] && echo "$content" | grep -qiE "$HEX_RE"; then
    report "$file" "$lineno" "raw migrated hex literal (use AppTheme.<token>)" "$content"
  fi

  if ! is_in_theme_dir "$file" && echo "$content" | grep -qE "$OPACITY_RE"; then
    report "$file" "$lineno" "inline Color.opacity literal (use AppTheme.<token>)" "$content"
  fi

  if ! is_in_theme_dir "$file" && echo "$content" | grep -qE "$FONT_RE"; then
    if ! is_exempt_font_site "$file" "$lineno"; then
      report "$file" "$lineno" ".font(.system(...)) call (use Font.app* or add to EXEMPT_FONT_SITES.md)" "$content"
    fi
  fi
}

scan_diff() {
  local current_file="" current_line=0 line content

  while IFS= read -r line; do
    case "$line" in
      "+++ b/"*)
        current_file="${line#+++ b/}"
        continue
        ;;
      "+++ /dev/null"|"--- "*|"diff --git "*|"index "*|"new file mode "*|"deleted file mode "*|"old mode "*|"new mode "*|"similarity index "*|"rename "*|"copy "*|"Binary files "*)
        continue
        ;;
    esac

    if [[ "$line" =~ ^@@\ -[0-9]+(,[0-9]+)?\ \+([0-9]+) ]]; then
      current_line="${BASH_REMATCH[2]}"
      continue
    fi

    if [[ "$line" == +* ]] && [ -n "$current_file" ]; then
      content="${line:1}"
      case "$current_file" in
        "$NATIVE_UI_REL"/*.swift)
          check_line "$current_file" "$current_line" "$content"
          ;;
      esac
      current_line=$((current_line + 1))
    fi
  done < <(git diff --no-color -U0 "$BASE_REF" -- "$NATIVE_UI_REL")
}

scan_all() {
  local hit file lineno content

  while IFS= read -r hit; do
    file="${hit%%:*}"
    lineno="${hit#*:}"
    lineno="${lineno%%:*}"
    content="${hit#*:*:}"
    check_line "$file" "$lineno" "$content"
  done < <(grep -rEn -i --include='*.swift' "($HEX_RE)|($OPACITY_RE)|($FONT_RE)" "$NATIVE_UI_REL" || true)
}

case "$MODE" in
  diff) scan_diff ;;
  all)  scan_all ;;
  *)
    echo "Unknown MODE: $MODE (expected 'diff' or 'all')" >&2
    exit 2
    ;;
esac

if [ "$violations" -gt 0 ]; then
  echo ""
  echo "theme-drift check failed: $violations violation(s)."
  echo "See docs/plans/2026-04-27-002-refactor-swift-theme-tokens-typography-plan.md"
  exit 1
fi

echo "theme-drift check passed (mode=$MODE)."
exit 0
