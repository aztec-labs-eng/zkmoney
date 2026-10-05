# Earn scaffold: handoff

Last updated 2026-10-05 in Codex. Read this first if you are picking the work up in another tool.

## LABS-38 design update (2026-10-05)

Home follows the shared-core-account reference: a Main account/Savings dropdown, combined balance in its popup, square action tiles, and the existing Transactions/Pending feed. The Savings page keeps the new token/APY balance header and Add funds / Move to Main / Withdraw tiles, but Harry requested the previous full-width compound-growth bar chart, streak and history below it. Move to Main is disabled for an empty position; direct Savings withdrawal is still unavailable. Daily payouts and invented reward transactions from the visual reference are not implemented: option 3 compounds through the share price. Keep PR #2198 in draft.

The local preview uses `?demo=savings&earnMock=fast`: completed sends, receives and a deposit instead of stuck deposits with manual-sweep actions. The recovery scenario remains available for recovery testing. No live recovery logic was removed. Wallet typecheck and 29 focused Home/Savings tests verify compound projections, fees, pending/settled transfers, both account views, and balance visibility. Browser QA covers desktop and phone. Local demo remains on port 5178.

## What this is

A UI scaffold for the zk.money **Earn** feature (Sky Savings Rate on zkDAI). It matches the Figma "Earn" section and reads everything through one port, `EarnService`, so Leila's real adapter for **Approach 3 (SkyPortal in periphery)** can replace the browser-local mock with no UI edits. It is **not** Leila's solution; it is the UI that plugs into it. See `scaffold-plan.md` (the design), `port-signatures.ts.txt` (the intended module signatures; the repo's `types.ts` is the source of truth where they differ), `option3-spec.md` (Leila's spec), `open-questions.md`, `tasks.md`.

Branch `harry/earn-scaffold`, worktree `~/obsidion-wallet-qa/earn`, based on Maria's draft PR #2113 (`maria/earn-savings-page`), which is 4 commits behind `next`. Maria's components are kept; her browser-local ledger (`earnLedger.ts`, `useEarn.ts` in web-wallet) has been replaced by the port.

## Figma

File `zs3tOmdrtUhPbpkREm4Mky` ("zk.money (waitlist user)"). Page `11756:64101` holds two sections: **Earn** = `11799:68812` (build this; seven desktop frames 1280×832, no phone frames) and **Earn vertical** = `11779:285` (older layout; ignore). Frame ids: `11799:68813` Home, `11799:70803` Earn empty, `11799:69282` Add funds sheet, `11799:69529`/`11799:69751` Earn funded (tick A/B), `11799:69972` Withdraw sheet, `11799:69148` Home after.

## Product decisions (taken, do not reopen)

The product is called **Savings**; internal `EarnService` names and `/earn` remain stable. Home has Account/Savings tabs within its existing wallet card. Account preserves the wallet's balance and actions. Savings shows the same position as the detail page, a live six-decimal estimate, recent transfers and a View earnings link. The sidebar retains the dedicated Savings page with its calculator and streak. Both surfaces open the same **Move funds** sheet with a swap-direction button; opening from Account starts Account → Savings, opening from Savings starts Savings → Account. The empty detail page starts in the funding direction.

Transfers are one-time only with a dollar slider, exact entry and Max. Include cents and recurring controls are absent. Pending activity says “Moving funds”; technical phase ladders stay out of the UI. Error and delay notices remain explicit. Calculator horizons are 1, 5 and 10 years. Projections use effective APY, including automatic compounding; hypothetical monthly contributions land at month end. Between-read balances use a 365-day year, matching Sky's APY conversion. Daily/monthly/yearly estimates compound too.

On the mock Account never moves, Savings wears a Mock rail pill and fees are labeled placeholders. Stakes/exits count against the $2,500 per-operation limit. Manual finalize/sweep/recover actions remain disabled; only Check again is live. Savings transfers also appear in Account transactions and global Activity, using Account-side debits and net credits. Exit to Ethereum remains a follow-up.

The first-$1 milestone is replaced by an earning streak with 7, 30 and 100-day milestones. It counts completed days from the optional verified `EarnPosition.earningSince` date, preserves the date through top-ups and partial exits, and starts fresh after a fully withdrawn position is funded again. It has no bonus yield or daily check-in requirement. The mock panel can preview each milestone; the real adapter must supply the verified start date or omit it.

## Architecture in one paragraph

`packages/front-core/src/core/services/earn/` owns the vocabulary: `types.ts` (port + domain types, base-unit `bigint` at the boundary), `earnCopy.ts`/`earnSteps.ts` (phase copy table, ladder, `durationCopy`, `apyLabel`), `earnMoveView.ts` (pure: delayed / exits / funds location / ETA), `earnSummary.ts` (the one view-model the screens read), `earnMath.ts` (Maria's math with `apy` as a parameter), `EarnPreferencesStore.ts`, `mockProfiles.ts` + `MockEarnService.ts` (the mock adapter: phases derived from elapsed time, speeds realistic/fast/instant, scripts `stalled|stuck-sweep|sky-paused|cap|fail|frozen|reorg|seeded|figma`), all re-exported through `index.ts` → `services/index.ts` → `@obsidion/front-core`. `packages/front-core/src/hooks/useEarn.tsx` has `EarnServiceProvider`, `useEarnService`, `useEarn`, `useEarnPreferences`. `packages/web-wallet/src/features/earn/` holds the UI: `earnGateway.ts` (builds the mock from `earnMockRailEnabled`, memoised per page load) and `earnMockOptions.ts` (`?earnMock=fast,stalled` parsing, latched in sessionStorage), `earnFormat.ts` (the only bigint→display module), `EarnMoveRow`, `EarnHistoryCard`, `EarnBalanceCard`, `EarnUnavailableCard`, `EarnSheets` (+ `useEarnQuote`), `EarnMockPanel`, `EarnScreen`, plus Maria's `EarnPreviewCard`, `EarningsCalculator`, `earn.css`. Flag: `VITE_EARN_MOCK_RAIL=true` (`config/features.ts`: `earnMockRailEnabled`, `earnEnabled`); `config/env.ts` throws if it is set on mainnet; `.github/workflows/ci-web-wallet-preview.yml` sets it for staging previews only. Operations vocabulary (`earn-stake`/`earn-exit`) is in `features/operations/*`, `lib/analytics.ts` and the backend `zkmoney-api` events route.

Account activity follow-up: 53 UI/feed tests and wallet typecheck pass. Browser verified the Account debit row and the shared eye icon on Savings.

## Latest validation (2026-10-01)

The Home/Savings integration passes front-core build, wallet typecheck, 90 domain tests and 94 UI, navigation, gateway and mainnet-guard tests. Coverage includes bidirectional transfer switching, exact amounts, limits, settlement, six-decimal live Home estimates and unchanged mock Account balances. Browser QA covers laptop and phone layouts and simple pending copy. PR #2198 must stay in draft.

## Task status (ids from tasks.md)

T1–T18 are implemented. The route and navigation are flag-gated, the sheets use quotes and operations, the mock controls work, and EarnScreen/Home compose the port-backed UI. T19's local acceptance walk, preview guide and PR description are complete; the hosted staging acceptance walk is pending the preview deployment.

Verified locally: front-core build, wallet typecheck, staging-preview bundle build, package graph check (33 packages), 100 Earn service/hook tests, 154 wallet tests covering Earn/navigation/operations/capacity, and 46 analytics API tests. Browser walk: empty Earn, Add $1,000, proving stage, pending transfer, settled balance, partial $500 withdrawal, fee quotes, disabled automatic transfers, Home banner and unchanged Home balance. Checked the desktop layout at 1280×832.

The final pass corrected missing preferences initialization, a macOS collision between `AddressCapacity.tsx` and `addressCapacity.ts` (component renamed to `AddressCapacityPanel.tsx`), net stake amounts in history, mock timing in history, withdrawal Max above $2,500, and button reset styles that caused overflow. The submodule pin and compiled contract artifacts are unchanged.

PR: https://github.com/aztec-labs-eng/obsidion-wallet/pull/2198. It remains a draft. `ci-draft` requires Harry's explicit approval under AGENTS.md; approval was requested in Codex and is not assumed. Use [the preview guide](../../packages/web-wallet/src/features/earn/README-earn-scaffold.md) for the local URL and test scripts.

Home Transactions/Activity now include Savings rows. P1: T21 EarnExitModal (real finalize/sweep/recover/raw-sUSDS), T22 analytics funnel. Leila's real adapter and contracts are outside this scaffold.

After simplifying Earn to one-time transfers: wallet typecheck and 10 Earn screen/panel tests passed. The local browser confirms Add funds opens without a frequency selector and loads its quote. Deposit presets are replaced by a dollar slider bounded by the quoted maximum; dragging, one-cent keyboard changes, exact entry and Max share the same amount. The slider-selected amount passes the existing five screen flow tests and wallet typecheck. The earlier Include cents removal also passed front-core build and 59 Earn service/hook tests.

Streak validation: front-core build, wallet typecheck, 49 domain tests and 10 wallet tests passed. Browser checks covered the empty state and switching from 100 days back to 7 days. The preview is left on the 7-day example.

## Local toolchain (all working on this Mac as of 2026-09-30)

- Node 22 is installed; `pnpm` and `yarn` are not on PATH. Use corepack shims: `corepack enable --install-directory <dir> pnpm yarn` then put `<dir>` first on PATH (the repo pins pnpm 9.14.4; vendored oxide pins yarn 4.5.2). Foundry is at `~/.foundry/bin` (`forge` needed). `timeout` does not exist on macOS.
- `vendor/oxide` is a private submodule; SSH keys are not set up here, so fetch over HTTPS with the gh login: `git -c url."https://github.com/".insteadOf="git@github.com:" -c credential.helper='!gh auth git-credential' submodule update --init --recursive --depth 1 vendor/oxide` (the `--recursive` matters: nested `lib/nitro-validator`, `forge-std`, `solidity-lib`). Then re-run `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts` because the vendored yarn-project packages are pnpm workspace members.
- Noir artifacts are not compiled locally. Use CI artifacts matching the checkout and its vendored contract pin: `gh run download <run-id> --repo aztec-labs-eng/obsidion-wallet -n contract-artifacts -D packages/contracts/src/artifacts/target` (that directory is gitignored; do not assume artifacts from unrelated contract revisions match).
- Build order: `pnpm --filter '@obsidion/sdk...' --filter '@obsidion/config-client...' --filter '@obsidion/passkey-web...' --filter '@obsidion/web-ds...' --filter '@obsidion/proving-progress...' --filter '!@oxide/*' -r --if-present run build`, then `pnpm --filter @obsidion/front-core build` after any front-core change (web-wallet resolves front-core from its `dist`, no source alias). front-core tests: `cd packages/front-core && pnpm exec vitest run test/services/earn`. web-wallet tests: `cd packages/web-wallet && pnpm exec vitest run test/earn*.test.*` (some mock `@obsidion/front-core` from source and don't need the rebuild).
- Prettier: `.prettierrc` is printWidth 100, semi false. Run `pnpm exec prettier --write <files>` only on files you own.
- Live dev server: `VITE_EARN_MOCK_RAIL=true corepack pnpm --filter @obsidion/web-wallet dev --host 127.0.0.1 --port 5178 --strictPort`, then open `http://127.0.0.1:5178/earn?demo=savings&earnMock=fast` (demo mode: populated wallet, no chain/passkey/config service, dev-only). `?earnMock=fast` speeds the mock to ~35 s per stake; `?earnMock=instant` for tests; add scripts with commas.

## Shipping plan

1. Commit and push on `harry/earn-scaffold` to existing **draft PR #2198** against `next`.
2. Ask Harry before adding the `ci-draft` label (repo rule); CI typechecks and runs the suites.
3. Add the `preview-wallet` label for a `wallet-pr-N.staging.zk.money` preview (basic auth; credentials are in the staging CloudFront KVS key `preview-basic-auth`, not in the repo). The flag is set for staging previews by the workflow change in T8.
4. Keep the PR in draft until Harry explicitly asks to make it ready for review. Questions for Leila/Maria are in `open-questions.md`.
5. Linear: the Earn work has no ticket yet; the QA tickets from 25 Sept are ULT-1123…1140 (Main-net QA cycle, team Ultra).

## Things not to do

- Do not add `vendor/oxide` changes or `packages/contracts/src/artifacts/target` to a commit (ignored; the submodule pointer must stay at the pinned commit).
- Do not run `prettier --write` across files you did not change: this checkout's prettier reformats unrelated nested ternaries and one-line CSS rules.
- Do not put the port in web-wallet: layering (CLAUDE.md) puts it in front-core, and CI builds front-core.
- Do not let the mock touch `WithdrawalStorage`/`SIPADepositStore`; it has its own `RecordStorage` key `@obsidion/earn/mock-records`.
