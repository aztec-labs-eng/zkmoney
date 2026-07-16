# design-sync notes: zk.money Design System v2

- This DS is a **React re-creation** of the SwiftUI mobile design system (`packages/mobile/wallet-mobile/modules/native-ui/ios/`), not a compiled artifact of it. The source of truth for visuals is the Swift code; the authored React package lives at `.design-sync/webds/` and is what the converter bundles. When mobile UI changes, `webds` must be updated by hand (specs in `.design-sync/specs/*.md` were extracted from the Swift sources on 2026-07-15).
- `buildCmd` is `cd .design-sync/webds && npm i && npm run build` (plain tsc + CSS concat; `src/styles/styles.css` + `src/styles/cards-modals.css` become `dist/styles.css`).
- **Render check browser**: no playwright browser cache on this machine; validate/capture run against system Chrome via `DS_CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.
- **Dark canvas**: preview card bodies are white; `cfg.provider = ZkMoneyRoot` wraps every preview in the dark `#181818` canvas. Without it everything renders white-on-white.
- Icons: `Icon.tsx` uses the exact SVG path data extracted from `IconShapes.swift` for custom glyphs; SF Symbol names are aliased to canonical names. The font is the repo's own `Sen` variable TTF copied into `webds/fonts/`; Sen is used for all text (display and body tokens).
- Component grouping comes from `webds/docs/<Name>.md` frontmatter `category:`; the doc body becomes the design-agent prompt (props table auto-appended).
- The older claude.ai/design project "zk.money Design System" (`f0e7decd-2074-4346-be5f-9cc2f55db1d3`) is a separate hand-built predecessor, used only as a token cross-reference. Do not sync into it.
- Figma refs: file `zs3tOmdrtUhPbpkREm4Mky` ("zk.money waitlist-user"), component sheet node `106:7546`; icons file `93HL8ArQuRkl17qKreGrWi` node `125:30`. Snapshots cached (gitignored) under `.design-sync/.cache/figma/`.
- Avatar gradients derive from a hash that must stay bit-identical to `src/utils/avatarColors.ts` (mobile); see `webds/src/avatarPalette.ts`.

## Preview-authoring gotchas (folded from wave learnings, 2026-07-15)

- A user-level PreToolUse hook blocks em/en dashes in every `.md` write (including `webds/docs/`); author docs with colons, commas, or parentheses. A second advisory hook suggests `title:` frontmatter and 100-char wrap; the DS docs keep category-only frontmatter deliberately.
- Preview cell grade keys are the export names; avoid reserved-ish names like `Error` (use `ErrorState`).
- Width-sensitive components are wrapped in fixed-width divs inside their previews (Numpad 320, PaymentMethodGrid/AmountChipRow 360, sheets/nav 360-390) instead of viewport overrides.
- ConfirmationSheetShell and CancelConfirmSheet are transparent chrome: compositions must supply the sheet background (`var(--surface-sheet)`, radius 24) themselves; SheetSurface would double the drag handle.
- AuroraBackground is tuned for a ~874pt canvas (washes compress in short frames); PurpleBlueGradientBackground sizes its blob in container-width units. Keep mockup frames near phone aspect.
- AmountChipRow glass vs flat variants look nearly identical on the dark canvas (white 5% vs 6%); correct per spec, not a bug.

## Known render warns

- (none: final validate expected clean; update if warns get triaged as legitimate)

## Re-sync risks

- The React package is a manual mirror: any SwiftUI change (AppTheme tokens, new components, metric tweaks) silently goes stale until someone re-extracts specs and updates `webds`. Diff `modules/native-ui/ios/Theme/*` against `webds/src/styles/styles.css` tokens on re-sync.
- Fonts are copied TTFs; if the app swaps typefaces the copies in `webds/fonts/` must be refreshed.
- The `DS_CHROMIUM_PATH` assumption breaks if Chrome moves or is uninstalled; install playwright chromium instead.
