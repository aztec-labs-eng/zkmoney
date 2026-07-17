# design-sync notes: zk.money Design System v2

- **Shape: storybook** (migrated 2026-07-17 from the package shape). The design system lives at `packages/design-system` (pnpm workspace member, name `@obsidion/web-ds`); its Storybook (v10, react-vite) is the fidelity oracle. `buildCmd` is `pnpm --filter @obsidion/web-ds build` (tsc + CSS concat; `src/styles/styles.css` + `src/styles/cards-modals.css` become `dist/styles.css`). Reference storybook builds into `.design-sync/sb-reference` (gitignored): run `pnpm exec storybook build -c .storybook -o <repo-root>/.design-sync/sb-reference` from `packages/design-system`. Rebuild package and reference together whenever DS source changes.
- **Previews compile from story modules.** `.design-sync/previews/` is intentionally empty: the 58 package-shape owned previews were deleted in the migration (git history retains them). Stories in `packages/design-system/src/components/*.stories.tsx` are the single source of truth; own a preview file only to fix a genuine divergence, never as a routine step.
- This DS is a **React re-creation** of the SwiftUI mobile design system (`packages/mobile/wallet-mobile/modules/native-ui/ios/`). The Swift code is the visual source of truth; when mobile UI changes, the React package must be updated by hand (specs extracted 2026-07-15 in `.design-sync/specs/*.md`). The old authored copy at `.design-sync/webds/` is retired and stale: do not edit it; safe to delete in a future cleanup.
- **Render/capture browser**: no playwright chromium cache on this machine; all validate/capture/compare runs need `DS_CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.
- **Dark canvas**: `cfg.provider = ZkMoneyRoot` wraps every preview in the dark `#181818` canvas (matches the `.storybook/preview.tsx` decorator). Without it everything renders white-on-white.
- **Config knobs in force**: `titleMap {"AllComponents": null}` excludes the Storybook overview page (Overview/All Components) from the sync; `overrides.PrimaryGradientButton.cardMode = "column"` (Dark story is wider than a grid cell); 27 other `cardMode: column` overrides carried from the package shape. TransactionKindChip has 7 stories: capture it with `--max-stories 7` (default cap is 6).
- Icons are inline SVG path data extracted from `IconShapes.swift`; SF Symbol names alias to canonical names. Sen variable TTF (in `packages/design-system/fonts/`) is the only font.
- Component grouping and prompt text come from `packages/design-system/docs/<Name>.md` frontmatter `category:`; story titles use the same category names.
- **Canonical sync target (pinned): "zk.money Design System v2" in the Aztec Labs team workspace** (`9fa12ec4-d9b7-4371-99e6-8941cb598b17`, michael@aztec-labs.com login). The personal-workspace copy (`c40aecfc-4567-4a6b-aed6-957cc9950b89`, michael@digital.com.au) was synced and anchored 2026-07-17 and is no longer updated by /design-sync; swap the config `projectId` (and /design-login) to re-point. The team workspace also holds Alejo's separate "Aztec Design System" project: never sync into it.
- The older claude.ai/design project "zk.money Design System" (`f0e7decd-2074-4346-be5f-9cc2f55db1d3`, personal workspace) is a separate hand-built predecessor, used only as a token cross-reference. Do not sync into it.
- Figma refs: file `zs3tOmdrtUhPbpkREm4Mky` ("zk.money waitlist-user"), component sheet node `106:7546`; icons file `93HL8ArQuRkl17qKreGrWi` node `125:30`.
- Avatar gradients derive from a hash that must stay bit-identical to the mobile app's `src/utils/avatarColors.ts`; see `packages/design-system/src/avatarPalette.ts`.

## Grading gotchas (folded from wave learnings, 2026-07-17)

- [GENERAL] Compare sheets downscale small chips and text into false deltas (selected-looking chips, wrong-looking labels). Judge anything small from the full-res `_screenshots/compare/raw/` pair before flagging it.
- A user-level PreToolUse hook blocks em/en dashes in every `.md` write; author docs and notes with colons, commas, or parentheses.
- Preview cell grade keys are display-name forms of story export names; avoid reserved-ish export names like `Error` (Toast uses `ErrorState`, grade key "Error State").
- AmountChipRow glass vs flat variants look nearly identical on the dark canvas (white 5% vs 6%); correct per spec, not a bug. Its Glass story seeds the $25 chip selected (brand gradient): expected on both panels.
- ConfirmationSheetShell and CancelConfirmSheet are transparent chrome: story compositions supply the sheet background (`var(--surface-sheet)`, radius 24) themselves.
- AuroraBackground is tuned for a tall canvas (washes compress in short frames); keep mockup frames near phone aspect.

## Known render warns

- (none: final validate clean; `[GRID_OVERFLOW]` on PrimaryGradientButton resolved via `cardMode: column`)

## Re-sync risks

- The React package is a manual mirror of SwiftUI: any AppTheme/metric/component change in `modules/native-ui/ios/` silently goes stale until specs are re-extracted and `packages/design-system` updated. Diff `Theme/*` against `src/styles/styles.css` tokens on re-sync.
- The uploaded project contains hand-edited preview pages ("Design System Preview copy.html", "Liquid Glass Secondary Button copy.html", `liquid-glass-tabbar.js`, `image-slot.js`, `liquid-glass*.js`, `design_handoff_liquid_glass_dark_button/`) that are NOT produced by this build; they are user-authored and must not be deleted by sync reconciliation. The `__collapseRings` and `--font-body` patches inside "Design System Preview copy.html" are dead code once this v2 bundle is uploaded (repo already has one-element avatars and Sen body font): suggest removing them on the next page edit.
- `.design-sync/webds/` is the retired package-shape source; it no longer feeds anything. Delete it (and its NOTES references) in a future cleanup commit to avoid confusion.
- `DS_CHROMIUM_PATH` assumes Chrome at the standard path; breaks if Chrome moves. Installing playwright chromium removes the dependency.
- TransactionKindChip verifies fully only with `--max-stories 7`; a plain capture covers 6 of 7 and the tail story rides verified-by-upload.
- Interactive story hosts (TabBar, TabBarShell, GradientToggle, AmountChipRow) seed state with `useState`; captures show the seeded initial state. If a future story seeds randomized or time-based state, pin it (frozen clock only stabilizes dates).
