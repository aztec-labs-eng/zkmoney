# Savings: handoff for Joe

Updated October 6, 2026. Start here, then read [the integration map](./INTEGRATION.md). This supersedes the original option-3/SIPA scaffold plan.

## Where the work is

- Draft PR: [obsidion-wallet #2198](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2198), branch `harry/earn-scaffold`, base `next`. Keep it in draft.
- Existing worktree: `~/obsidion-wallet-qa/earn`. Dependencies and compiled artifacts are already present on Harry's Mac.
- Hosted preview: [Savings](https://wallet-pr-2198.staging.zk.money/earn). It uses staging preview authentication and wallet sign-in; it is still a mock Savings service. A pushed commit is not evidence that its preview has deployed.
- Local demo: [Savings with a populated account](http://127.0.0.1:5178/earn?demo=savings&earnMock=fast). It requires the dev server below; fixtures do not work on the hosted preview.

## Product decisions already made

Home follows LABS-38: Main account/Savings dropdown, shared balance presentation, square action tiles, and Transactions/Pending. The dedicated Savings page keeps the balance and actions at the top, history directly below (five rows then See all), the compound-growth calculator and earning streak. The Home link is View Savings. Product copy says Savings; internal `EarnService` and `/earn` names stay stable.

Both surfaces share the Move funds sheet, with reversible Main ↔ Savings direction, dollar slider, exact entry, Max, and one combined fee. Transfers are one-time. Include cents, recurring controls, token badge, mock badge and technical phase ladders are absent by Harry's request. Ordinary progress is a single Moving badge. Delay/recovery states remain explicit. Transfers appear once per surface with the appropriate account perspective. Direct Savings withdrawal to Ethereum and manual recovery controls remain disabled.

The calculator offers 1, 5 and 10 years and compounds effective APY. Monthly calculator contributions are hypothetical, not scheduled transfers. Home's Savings value estimates growth to six decimals between reads. Streaks count uninterrupted funded days, with no bonus yield or daily check-in; unknown cost basis or start dates must remain unknown.

## What works, and what is still simulated

The screens, navigation, operation handoff, fee presentation and activity feed are implemented against `EarnService`. Only `MockEarnService` is composed today. Its rates, fees, phase timing, hashes and Savings balance are simulated. Main's actual balance is not debited. Existing transaction appearance is not evidence of a real transfer.

October 6 preparation updates the port to escrow terminology (`executingEscrow`, `hashes.escrowRun`, `escrowRun` action), splits fee data into `releaseTip`, `portalCut`, `escrowTip` and `total`, and identifies escrow/external recovery locations. The mock preserves its $0.55 transfer fee; new direct-L1 mock quotes have no Sky portal cut. Old saved demo records migrate on load without changing booked amounts, and old `stuck-sweep` links alias to `stuck-escrow`.

The branch now incorporates Joe's #2328 at `df914ad71434296463762f99119f841f400f6f02`, including its Oxide pin `32d9c6ab21defc54eb799bfb95661d3046e58f52`, through local merge `32a3e333a`. Neither upstream PR was merged on GitHub. The dependency closure builds.

Added integration components: explicit profile selection for sUSDS, factory/chain/rollup checks, SDK reads for share value and rate, a pinned second-token runtime with its own signer, and a strict versioned `SavingsMoveStore`. Settlement can persist a discovered deposit before touching the PXE. These components are **not mounted as a live EarnService**. `VITE_SAVINGS_LIVE=true` is an opt-in guard for the runtime, not a switch that completes UI wiring; it rejects mainnet/sandbox and mixed mock/live builds. No deployment workflow enables it.

Read-only staging verification on October 6 found that the v12 escrow factory connects the published Main and v12-sky portals. At Sepolia block 11853718 the shares converted 1:1; `ssr()` was unavailable, so live APY must stay unknown. The published staging-v5 wallet profile, current version 0.23.0, still has **no assets map**. Main boots normally without one. No shared profile, contracts or production service was changed. See [INTEGRATION.md](./INTEGRATION.md) for exact remaining work.

## Start the local demo

From the worktree, with pnpm 9.14.4 available:

```sh
VITE_EARN_MOCK_RAIL=true corepack pnpm --filter @obsidion/web-wallet dev --host 127.0.0.1 --port 5178 --strictPort
```

Use `?demo=savings&earnMock=fast` for a transfer taking about 35 seconds, or `instant` for immediate settlement. Controls at the bottom reset/seed the simulated position. `fast,stuck-escrow` holds a transfer after release; `fast,sky-paused` holds an exit before release. See [the demo guide](../../packages/web-wallet/src/features/earn/README-earn-scaffold.md).

Web-wallet imports front-core from its build output. After changing front-core, rebuild it before browser checks. This installed checkout can use `corepack pnpm --filter @obsidion/front-core build`; a clean checkout should use the root `pnpm build:web-deps` closure. If nested commands resolve the wrong pnpm, create corepack shims in a temporary directory and prepend it to PATH. Do not repin Oxide or fetch unrelated contract artifacts to repair a local build.

## Coordination before live wiring

1. Confirm the canonical staging profile, its DAI/Sky deployments, escrow factory source and broadcaster routing. The overnight thread names `v12-sky`; the dev PoC addresses are not staging defaults.
2. Confirm who owns web composition, move persistence/sync and recovery UX. Joe's #2328 provides helpers; it does not implement a browser Savings service.
3. Confirm first-release scope: Main ↔ Savings only, or direct Ethereum withdrawal too. Agree the recovery path for failed releases and funded escrows.
4. Agree how moves are rediscovered after wallet restoration before promising restored earnings/streak history.

Keep upstream merges, shared profile publication and contract deployment with their owners. Keep #2198 draft. Live transactions remain disabled until the browser adapter and reload recovery are implemented and verified. No message has been sent to Joe. Historical design files remain for provenance and are marked superseded.

## Earlier escrow vocabulary validation

- front-core build and web-wallet TypeScript check passed.
- 109 front-core service/hook tests passed, including reload and completion of an old-format saved mock transfer.
- All 151 selected wallet tests passed across the initial run and a focused retry. One gateway case timed out under concurrent build/dev-server load; its standalone suite passed all 13 tests without code changes.
- Package graph check passed for 33 packages; changed TypeScript files pass Prettier and the diff passes whitespace checks.
- Local browser confirmed the Savings screen and the $1,000 transfer quote: one $0.55 fee and $999.45 net. The transfer progressed through Moving and settled at $999.45 with a completed history row and Move to Main enabled.

The upstream PRs report sandbox execution, but this branch has not run a live Sky transfer.


## Integration validation, October 6

The SDK dependency closure, front-core build, both wallet TypeScript projects and package graph (33 packages) passed. The 231 selected tests passed (9 SDK, 102 front-core, 120 wallet; the profile fixture was corrected to include Main and its suite rerun). The local mock Savings screen rendered after the dependency rebuild. New checks cover factory/asset mismatches, unknown rates, missing Savings configuration, mainnet refusal, lossless saved amounts, storage-write failure, concurrent writes and reloads. The real contract check was read-only; no funded Main → Savings → Main test has run. Browser submission, live quotes, activity deduplication, automatic polling and recovery UX remain unfinished. In particular, persisting before the PXE claim does not solve a crash after `store_deposit` succeeds but before `claimed` is saved; establish an idempotent reconciliation mechanism before enabling live moves.
