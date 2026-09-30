# Earn scaffold: handoff

Last updated 2026-09-30 by Harry's Claude Code session. Read this first if you are picking the work up in another tool.

## What this is

A UI scaffold for the zk.money **Earn** feature (Sky Savings Rate on zkDAI). It matches the Figma "Earn" section and reads everything through one port, `EarnService`, so Leila's real adapter for **Approach 3 (SkyPortal in periphery)** can replace the browser-local mock with no UI edits. It is **not** Leila's solution; it is the UI that plugs into it. See `scaffold-plan.md` (the design), `port-signatures.ts.txt` (the intended module signatures; the repo's `types.ts` is the source of truth where they differ), `option3-spec.md` (Leila's spec), `open-questions.md`, `tasks.md`.

Branch `harry/earn-scaffold`, worktree `~/obsidion-wallet-qa/earn`, based on Maria's draft PR #2113 (`maria/earn-savings-page`), which is 4 commits behind `next`. Maria's components are kept; her browser-local ledger (`earnLedger.ts`, `useEarn.ts` in web-wallet) is being deleted in favour of the port.

## Figma

File `zs3tOmdrtUhPbpkREm4Mky` ("zk.money (waitlist user)"). Page `11756:64101` holds two sections: **Earn** = `11799:68812` (build this; seven desktop frames 1280×832, no phone frames) and **Earn vertical** = `11779:285` (older layout; ignore). Frame ids: `11799:68813` Home, `11799:70803` Earn empty, `11799:69282` Add funds sheet, `11799:69529`/`11799:69751` Earn funded (tick A/B), `11799:69972` Withdraw sheet, `11799:69148` Home after.

## Product decisions (taken, do not reopen)

CTA "Add $X to Earn" · Include cents / Every month rendered but disabled with a Coming soon pill · "Total rewards" → "Growth", reward rows and the Total rewards|Balance value segment dropped · on the mock Home never moves and the page wears a "Mock rail" pill · fee rows show placeholder numbers with a "Fees are placeholders" note · Thursday cut = no Activity rows, no exit-to-L1 sheet, Finalize/Sweep/Recover visible but disabled, only Check again live · stakes/exits count against the $2,500 per-operation limit · desktop-only, Maria's 640px rules untouched.

## Architecture in one paragraph

`packages/front-core/src/core/services/earn/` owns the vocabulary: `types.ts` (port + domain types, base-unit `bigint` at the boundary), `earnCopy.ts`/`earnSteps.ts` (phase copy table, ladder, `durationCopy`, `apyLabel`), `earnMoveView.ts` (pure: delayed / exits / funds location / ETA), `earnSummary.ts` (the one view-model the screens read), `earnMath.ts` (Maria's math with `apy` as a parameter), `EarnPreferencesStore.ts`, `mockProfiles.ts` + `MockEarnService.ts` (the mock adapter: phases derived from elapsed time, speeds realistic/fast/instant, scripts `stalled|stuck-sweep|sky-paused|cap|fail|frozen|reorg|seeded|figma`), all re-exported through `index.ts` → `services/index.ts` → `@obsidion/front-core`. `packages/front-core/src/hooks/useEarn.tsx` has `EarnServiceProvider`, `useEarnService`, `useEarn`, `useEarnPreferences`. `packages/web-wallet/src/features/earn/` holds the UI: `earnGateway.ts` (builds the mock from `earnMockRailEnabled`, memoised per page load) and `earnMockOptions.ts` (`?earnMock=fast,stalled` parsing, latched in sessionStorage), `earnFormat.ts` (the only bigint→display module), `EarnMoveRow`, `EarnHistoryCard`, `EarnBalanceCard`, `EarnUnavailableCard`, `EarnSheets` (+ `useEarnQuote`), `EarnMockPanel`, `EarnScreen`, plus Maria's `EarnPreviewCard`, `EarningsCalculator`, `earn.css`. Flag: `VITE_EARN_MOCK_RAIL=true` (`config/features.ts`: `earnMockRailEnabled`, `earnEnabled`); `config/env.ts` throws if it is set on mainnet; `.github/workflows/ci-web-wallet-preview.yml` sets it for staging previews only. Operations vocabulary (`earn-stake`/`earn-exit`) is in `features/operations/*`, `lib/analytics.ts` and the backend `zkmoney-api` events route.

## Task status (ids from tasks.md)

Done, with tests: T1 port, T2 copy/steps, T3 move view, T4 math/format, T5 summary, T6 mock service (25 tests), T7 hooks/preferences, T8 flags, T9 gateway, T10 operations vocabulary, T12 move row, T13 history card, T14 balance + unavailable cards.

In flight or not started at the time of writing (check `git status` and the files): T11 provider mount + flag-gated route/nav + ledger removal (`App.tsx`, `ui/AppShell.tsx`, `platform/storage/rollupStorage.ts`, delete `earnLedger.ts`/`useEarn.ts`/`test/earnLedger.test.ts`, `test/mobileShell.test.tsx`), T15 sheets + `useEarnQuote`, T16 mock panel, T17 `EarnScreen` composition + `earn.css` + Home banner (`ui/screens/HomeScreen.tsx`, `ui/shell.css`), T18 `test/earnScreen.test.tsx`, T19 README/PR body, then a verify/review/fix pass. Known follow-up from T12: `earn.css` needs rules for `[data-pending]`, `.ww-earn-row__ladder`, `.ww-earn-row__exits`, `.ww-earn-row__subline`, and must replace `.ww-earn-row__amount span` with `.ww-earn-row__subline`. Until T11/T17 land, `EarnScreen`, `EarnSheets`, `EarnPreviewCard`, `EarningsCalculator` and `earnLedger` still import the deleted `./earnMath` and web-wallet typecheck fails on them.

P1 after Thursday: T20 Earn rows in Home Transactions/Activity, T21 `EarnExitModal` (finalize/sweep/recover/raw-susds), T22 analytics funnel.

## Local toolchain (all working on this Mac as of 2026-09-30)

- Node 22 is installed; `pnpm` and `yarn` are not on PATH. Use corepack shims: `corepack enable --install-directory <dir> pnpm yarn` then put `<dir>` first on PATH (the repo pins pnpm 9.14.4; vendored oxide pins yarn 4.5.2). Foundry is at `~/.foundry/bin` (`forge` needed). `timeout` does not exist on macOS.
- `vendor/oxide` is a private submodule; SSH keys are not set up here, so fetch over HTTPS with the gh login: `git -c url."https://github.com/".insteadOf="git@github.com:" -c credential.helper='!gh auth git-credential' submodule update --init --recursive --depth 1 vendor/oxide` (the `--recursive` matters: nested `lib/nitro-validator`, `forge-std`, `solidity-lib`). Then re-run `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts` because the vendored yarn-project packages are pnpm workspace members.
- Noir artifacts are not compiled locally. Download CI's: `gh run download <run-id> --repo aztec-labs-eng/obsidion-wallet -n contract-artifacts -D packages/contracts/src/artifacts/target` (any recent run; the artifact is identical across branches; that directory is gitignored).
- Build order: `pnpm --filter '@obsidion/sdk...' --filter '@obsidion/config-client...' --filter '@obsidion/passkey-web...' --filter '@obsidion/web-ds...' --filter '@obsidion/proving-progress...' --filter '!@oxide/*' -r --if-present run build`, then `pnpm --filter @obsidion/front-core build` after any front-core change (web-wallet resolves front-core from its `dist`, no source alias). front-core tests: `cd packages/front-core && pnpm exec vitest run test/services/earn`. web-wallet tests: `cd packages/web-wallet && pnpm exec vitest run test/earn*.test.*` (some mock `@obsidion/front-core` from source and don't need the rebuild).
- Prettier: `.prettierrc` is printWidth 100, semi false. Run `pnpm exec prettier --write <files>` only on files you own.
- Live dev server: `VITE_EARN_MOCK_RAIL=true packages/web-wallet/node_modules/.bin/vite packages/web-wallet --port 5178`, then open `http://localhost:5178/?demo=recovery` (demo mode: populated wallet, no chain/passkey/config service, dev-only) and navigate to `/earn`. `?earnMock=fast` speeds the mock to ~35 s per stake; `?earnMock=instant` for tests; add scripts with commas.

## Shipping plan

1. Commit on `harry/earn-scaffold`, push, open a **draft** PR against `next` (repo rule: PRs start as drafts). Merge-order note: none needed, this is independent of the reserved-names PRs.
2. Ask Harry before adding the `ci-draft` label (repo rule); CI typechecks and runs the suites.
3. Add the `preview-wallet` label for a `wallet-pr-N.staging.zk.money` preview (basic auth; credentials are in the staging CloudFront KVS key `preview-basic-auth`, not in the repo). The flag is set for staging previews by the workflow change in T8.
4. Greptile reviews non-draft PRs automatically; address, then ready for review. Share with Graham; questions for Leila/Maria are in `open-questions.md`.
5. Linear: the Earn work has no ticket yet; the QA tickets from 25 Sept are ULT-1123…1140 (Main-net QA cycle, team Ultra).

## Things not to do

- Do not add `vendor/oxide` changes or `packages/contracts/src/artifacts/target` to a commit (ignored; the submodule pointer must stay at the pinned commit).
- Do not run `prettier --write` across files you did not change: this checkout's prettier reformats unrelated nested ternaries and one-line CSS rules.
- Do not put the port in web-wallet: layering (CLAUDE.md) puts it in front-core, and CI builds front-core.
- Do not let the mock touch `WithdrawalStorage`/`SIPADepositStore`; it has its own `RecordStorage` key `@obsidion/earn/mock-records`.
