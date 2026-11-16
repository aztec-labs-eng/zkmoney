---
title: Wallet limits validation
---

# Wallet limits validation

This document records how the ULT-1144 wallet limits were validated: the published per-operation limit, the shared deposit capacity, pending-deposit reasons and recovery, the sponsorship allowance and the limits help. Each claim names the test or run that supports it and the kind of evidence it is. The validated source is the ULT-1152 branch at 084742c597, on the accepted ULT-1151 layer 43438418b0, which carries the compact limits presentation: one limit line per surface with an info button, one reason per problem, quiet healthy capacity and the shared About limits sheet. The layers are stacked in the order 1145, 1146, 1147, 1149, 1148, 1150, 1151, 1152 on trunk c62bed0205. Results recorded on earlier ULT-1152 heads name their head; they predate the presentation revision unless stated otherwise. The runs after the review corrections name their own source, a3430c8d03. The commits that change this document change only documentation. The rule for unknown capacity on connected deposits changed on 2026-09-29. [Unknown capacity on connected deposits](#unknown-capacity-on-connected-deposits) records that change and its validation. Rows that test the earlier rule are marked as superseded and keep their original evidence.

## Evidence kinds

| Kind | Meaning |
| --- | --- |
| Sandbox | A real Oxide portal on a local Aztec sandbox, driven by an SDK sandbox test. This is protocol evidence. |
| Unit | A package test with mocked collaborators. It proves wallet logic, not contract behavior. |
| Upstream | A test in the vendored Oxide repository at the recorded pin edf0c71d54. |
| Capture | A UI capture with fixtures and blocked external traffic (`pnpm ui:capture`). It shows how a screen renders and behaves in the browser. It never proves protocol behavior. |
| Source | A conclusion from reading unchanged source, with no run. |

## Product decisions under test

- **Per-operation limit.** Deposits and withdrawals are each limited to USD 2,500 gross, fees included. A deposit counts the USD value sent; a withdrawal counts the USD value taken from the balance. The valuation is a disclosed nominal $1 per token Main's rows of the pinned forwarding table accept, matched by token address, not by symbol. It is not a market price. A product row's token, such as Savings' sUSDS, has no valuation and is not named.
- **Rows credit their own token.** Each row of the pinned forwarding table credits its own L2 asset one to one, less that row's fixed fee, in the token's own units. The deposit screens state the fee in the row token's units and say what the picked token credits. Only a swap input credits another token: the mainnet USDC and USDT, which oxide's SIPA swaps into DAI through the 3pool while the mainnet table has no USDC or USDT row. Swap wording appears only for those inputs, and a row is never described as converted to DAI.
- **Swap routes.** The nominal valuation checks the public limit only. It does not give a swap-credit quote. The portal credit of a connected swap-input deposit, and therefore its capacity fit, is unknown before the send. A USDC or USDT deposit on a table that lists their own rows is not a swap route: its credit, and so its capacity fit, is known.
- **Protocol ceiling.** Each row's portal `TX_AMOUNT_CAP()` (2,583 DAI of net settlement credit on the sandbox and in oxide's deploy default), read from the portal, is a separate internal check and is never shown as the product limit. A deposit is checked against the cap and the capacity bucket of the row its token settles on, never the pinned bridge's.
- **Shared capacity.** Capacity is shared by everyone and refills continuously. It does not reset at midnight. A capacity read reserves nothing. No surface says that unknown capacity is enough.
- **Unknown capacity on connected deposits.** Capacity is unknown when the read is loading, failed or out of date, when the active bucket cannot be found, when the portal has no capacity getters, or when the route cannot compute the portal credit (a swap input). A deposit from a connected wallet goes ahead when capacity is unknown, and the form and the confirmation say nothing about capacity. Capacity holds the deposit only when it is known not to take it: a current read shows a shortfall or an empty bucket, the amount is above the bucket ceiling or the per-operation cap, or the chain, portal, token or decimals do not match the bucket, including an Aztec node that follows another L1 chain. A failed read does not clear that evidence: while the last snapshot the store published as current is younger than the store's 30-second freshness limit, a shortfall, empty bucket or mismatch that it shows still holds the deposit. The check before the transfer and each desktop recheck apply the same rule to a new read. If that read has not answered after 8 seconds, the check uses the store's current state, so a current shortfall that another read published still holds the deposit. The fee check, the public limit, the protocol ceiling, the balance, screening, the chain check and the unresolved desktop-send hold are unchanged. Registration payments still need a current fit. The address, QR and request surfaces still show unknown capacity and warn before an address is shared.
- **Embedded request addresses.** An address embedded in a request link stays unproven for capacity, because rollup and token checks cannot establish its portal. The wallet does not fall back to the active bucket and adds no request-protocol scope. The unknown-capacity sharing warning repeats, and the public-limit and fee gates stay in place. A freshly resolved active address may use the active bucket. A fixed ask that is known not to fit is blocked. This is a current limitation of embedded links.

## Build and environment

| Check | Command | Result |
| --- | --- | --- |
| ClaimFPC artifacts (earlier revision, superseded) | Compared the handoff source identities with the tree, then copied the 39 files after sha256 verification | Contracts tree 87f651315e, `claim_fpc` tree 4a608dee9a, `ClaimFPC.ts` 0d3e464e5f, circuits tree 08913507ff, Oxide gitlink edf0c71d54 and its token and broadcaster trees, and the three build scripts match. Compiler: aztec 5.2.0, nargo 1.0.0-beta.25 (noirc 75061fab). `scripts/build_contracts.sh` is unchanged and does not call the trunk's new contract package scripts. This row belongs to the summary-utility revision; the stack no longer changes any Noir contract. |
| ClaimFPC artifacts (current) | Replaced the three stale `claim_fpc` runtime artifacts from the verified baseline `artifacts/baseline-4e4a2fdd096a`, checking each file's hash before and after | `claim_fpc-ClaimFPC.json` dadb07bc81a4, `claim_fpc-ClaimFPC.json.bak` d0a1dcd767aa, `codegenCache.json` 57d10ede60ae. The stack changes no Noir contract. |
| Install | `CI=1 pnpm install --frozen-lockfile --offline` | exit 0 at 2c8b9983b4 |
| Browser dependency build | `PATH=/opt/foundry/bin:$PATH pnpm build:web-deps` | exit 0 at 2c8b9983b4 and f7fc9bc111 |
| Package graph | `pnpm graph:check` | passed for 34 workspace packages at 2c8b9983b4 |
| Web wallet types | `cd packages/web-wallet && pnpm typecheck` | exit 0 at 2c8b9983b4, 3aff0631c7, 084742c597, a3430c8d03, 77e1141e02, 97b835df5a and f7fc9bc111 |
| Capture fixture tests | `cd packages/web-wallet && pnpm exec vitest run test/dev/captureFixtureControl.test.ts test/dev/captureSipaTerms.test.ts test/dev/flowCaptureFixtures.test.ts` | 15/15 passed at 3aff0631c7 and 084742c597; 16/16 at a3430c8d03; 17/17 at 77e1141e02, 97b835df5a and f7fc9bc111 |
| Presentation revision tests (ULT-1151) | the affected web-wallet suites, run by ULT-1151 | 44 files, 726 tests passed at 60a7e0fedd; its reviewer ran 39 files, 449 tests at 43438418b0; typecheck exit 0 |

Neither the later ULT-1152 commits nor the ULT-1151 presentation revision change a manifest, a lockfile or any package source outside `packages/web-wallet`, so the install, dependency build and graph results stand.

## Final integrated validation

This layer was rebased onto the accepted ULT-1151 head 985fb04dd89c7ab98a00c3595b4208d68d0cfd61, which contains next 344a976cf2446cf9b3eff1b3a26ad83f98802cfb. Every result in this section ran on source 0b71c1187cfd398361fb91bdd6078c4358c8057a with a clean tree. Earlier sections keep their own source identities. The sandbox receipts under [Protocol runs](#protocol-runs) were not rerun, and no live-network or packaged native-wallet run was made.

| Check | Command | Result |
| --- | --- | --- |
| ClaimFPC artifacts | Reused the verified baseline files | `claim_fpc-ClaimFPC.json` dadb07bc81a4, `.bak` d0a1dcd767aa, `codegenCache.json` 57d10ede60ae. Next changes no contract source or the Oxide pin. |
| Browser dependency build | `PATH=/opt/foundry/bin:$PATH pnpm build:web-deps` | exit 0 |
| Package graph | `pnpm graph:check` | passed for 33 workspace packages |
| Web wallet types | `cd packages/web-wallet && pnpm typecheck` | exit 0 |
| SDK test typecheck | `cd packages/sdk && pnpm typecheck:test` | **failed**, exit 2 with 285 diagnostics in 67 files. See [SDK test typecheck](#sdk-test-typecheck). |
| Focused front-core tests | `cd packages/front-core && pnpm exec vitest run <18 files> --maxWorkers=2` | 18 files, 430 tests passed |
| Focused SDK unit tests | `cd packages/sdk && CI=true pnpm exec vitest run <5 files> --maxWorkers=2` | 5 files, 66 tests passed |
| Focused web wallet tests | `cd packages/web-wallet && pnpm exec vitest run <69 files> --maxWorkers=2` | 69 files, 1,237 tests passed |
| Registration capture harness | See [Registration capture harness](#registration-capture-harness) | 32/32 on the second run |

- **What the focused files are:** the stack's changed sandbox-free tests, plus next's tests of code the stack also uses:
  - SIPA claims and funding;
  - registration and its notifications;
  - paylink rescans and transfer metadata (#2027);
  - the claim flow (#2021);
  - withdrawal labels (#2046);
  - the activity hook (#2071).
- **The lists:** `rebase-next-20260928/1152-evidence/suite-*.txt`.
- **Why `pnpm exec`:** `pnpm test <files>` rejects vitest's worker flags, so the runs call each package's own `vitest run`.
- **Captures:** the seven browser runs are under [Runs on next 344a976cf](#runs-on-next-344a976cf).

## Unknown capacity on connected deposits

On 2026-09-29 the product owner changed the rule for unknown capacity on deposits from a connected wallet. The reported case was a USDC or USDT deposit from Ethereum mainnet through WalletConnect. The form showed "Capacity can't be checked for USDC deposits right now." and held the deposit, even with a full bucket. [Product decisions under test](#product-decisions-under-test) states the current rule. The results in this section ran on source d50ccd08ef (branch `fix/deposit-unknown-capacity` on next 3e0195e323) with a clean tree, unless a row says otherwise. The change is wallet logic only. No sandbox, live-network or mainnet transaction was run for it.

| Check | Command | Result |
| --- | --- | --- |
| Contract artifacts | `pnpm build-contracts` | exit 0, compiled locally on next 3e0195e323 |
| Browser dependency build | `PATH=/opt/foundry/bin:$PATH pnpm build:web-deps` | exit 0 on next 3e0195e323. Through d50ccd08ef the branch changed only a comment outside `packages/web-wallet`, which this build does not include. 1a4ea7041d changes front-core; its build is recorded below. |
| Package graph | `pnpm graph:check` | passed for 33 workspace packages |
| Web wallet types | `cd packages/web-wallet && pnpm typecheck` | exit 0 |
| Focused web wallet tests | `cd packages/web-wallet && pnpm exec vitest run test/features/deposit/capacity/fundingCapacity.test.ts test/features/deposit/fundingPreflight.test.ts test/features/deposit/depositFromWalletModal.test.tsx test/features/deposit/fundDeposit.test.ts` | 4 files, 138 tests passed. At 1772f79a8d, which adds only the `invalid` node-answer case, 140 passed and typecheck exited 0. |
| Front-core eligibility tests | `cd packages/front-core && pnpm exec vitest run test/oxide/portalCapacityEligibility.test.ts` | 10 tests passed. At d50ccd08ef the branch changed only the `isCapacityAffirmative` comment in front-core. |
| Full web wallet suite | `cd packages/web-wallet && pnpm exec vitest run --maxWorkers=4 --minWorkers=1` | 307 files, 4,260 tests: 4,259 passed and 1 failed, in 308 s. The failure is `campaignClaimNotice.test.ts` "a notice an earlier build owed in localStorage is imported with the database and sent". It fails the same way with the `packages/web-wallet/src` tree of next 3e0195e323, and none of its imports changed. |

What the tests show:

- **Classification.** [`fundingCapacity.test.ts`](../packages/web-wallet/test/features/deposit/capacity/fundingCapacity.test.ts) classifies each capacity state as fits, unknown, short or unsupported. A portal without capacity getters is unknown. A chain, portal, token or decimals mismatch is unsupported, and so is a read that failed because the Aztec node follows another L1 chain. Other failed node reads (not synced, failed, invalid) are unknown. In every case the form's gate equals the gate of the check before the transfer, under both the connected-deposit rule and the stricter default.
- **Form.** `fundingCapacity.test.ts` and [`depositFromWalletModal.test.tsx`](../packages/web-wallet/test/features/deposit/depositFromWalletModal.test.tsx): for USDC and USDT, a full bucket, a low nonzero bucket, a failed read and a missing bucket give no capacity line and no Check again, and Deposit funds is available. For DAI, a failed read, a missing bucket, a pending read and an out-of-date read do the same.
- **Transfer.** `depositFromWalletModal.test.tsx` confirms each of these cases through the real check and reaches the gateway's transfer. [`fundDeposit.test.ts`](../packages/web-wallet/test/features/deposit/fundDeposit.test.ts) runs the real `fundDeposit` with the real check. When capacity cannot be read or has no bucket, `fundDeposit` requests the USDC or USDT transfer from the connected wallet, and on the desktop path it opens the helper and the recheck passes.
- **Kept blockers.** An empty bucket holds a USDC or USDT deposit in the form and before the transfer, on the browser-wallet and desktop paths. A DAI shortfall, the bucket ceiling, the per-operation cap, a mismatch, a changed fee, the $2,500 limit, the balance and screening still hold the deposit.
- **Slow read and node chain.** [`fundingPreflight.test.ts`](../packages/web-wallet/test/features/deposit/fundingPreflight.test.ts): a store whose node follows another chain stops the transfer, and a node that has not synced does not. After 8 seconds the check uses the store's current state. A shortfall or a mismatch that another read published meanwhile stops the transfer. A shortfall older than the store's 30-second freshness limit does not. The test also checks that 8 seconds is less than the desktop recheck budget of 15 seconds.
- **Earlier rule.** Against the source of next 3e0195e323, 26 of the new modal and gateway cases fail. They include the kept-blocker USDC and USDT cases, because the earlier form held every USDC and USDT deposit before it reached those gates. Against f066f70293, the commit before the corrections in b331d10f37, 9 of the correction cases fail. Against b331d10f37, the 2 node-chain cases added in d50ccd08ef fail.
- **Other surfaces.** Registration payments, the address and QR screens, request links and About limits keep the stricter rule. This change does not touch their code, and `fundingCapacityView` and `runFundingPreflight` keep that rule as their default.

Captures, run as under [Capture runs](#capture-runs) on port 5521, at d50ccd08ef:

| Plan | Viewport | Steps | Plan sha256 |
| --- | --- | --- | --- |
| `limits-usdc-over` | 1280x832 | 17/17 | `e032d3dc3ffd23981b46e6a57c2c089ffb203861a31b93d91fcaa85cc54dc71f` |
| `limits-usdc-over` | 390x844 | 17/17 | same |
| `limits-clock-ahead` | 1280x832 | 10/10 | `9a8f91aa1868b371452d9cd34127f705cc44bd5e4872944d8fcd028da56ff042` |
| `limits-clock-ahead` | 390x844 | 10/10 | same |

Each run has `ok: true` and no external request, console, page or verification error. `usdc-at-limit.png` shows a USDC deposit at $2,499.65 with no capacity line and Deposit funds available. `clock-ahead.png` shows the DAI form with the capture's two-hour clock skew, no capacity line and Deposit funds available.

Greptile's review of draft PR #2124 found that a read failing right after a current shortfall or empty bucket counted as unknown capacity, so the check before the transfer let the deposit through. In 1a4ea7041d the store marks whether its last snapshot was published as current (`lastWasFresh` on the `unavailable` state). Under the connected-deposit rule, `fundingEligibility` evaluates that snapshot while it is younger than the freshness limit, for the form and for the check before the transfer. The stricter default is unchanged. Results at 1a4ea7041d with a clean tree:

| Check | Command | Result |
| --- | --- | --- |
| Browser dependency build | `PATH=/opt/foundry/bin:$PATH pnpm build:web-deps` | exit 0, including the front-core change |
| Package graph | `pnpm graph:check` | passed for 33 workspace packages |
| Web wallet types | `cd packages/web-wallet && pnpm typecheck` | exit 0 |
| Focused web wallet tests | `cd packages/web-wallet && pnpm exec vitest run test/features/deposit/capacity/fundingCapacity.test.ts test/features/deposit/fundingPreflight.test.ts test/features/deposit/depositFromWalletModal.test.tsx test/features/deposit/fundDeposit.test.ts` | 4 files, 149 tests passed |
| Front-core capacity tests | `cd packages/front-core && pnpm exec vitest run test/oxide/portalCapacityStore.test.ts test/oxide/portalCapacityEligibility.test.ts` | 2 files, 65 tests passed |
| Full web wallet suite | `cd packages/web-wallet && pnpm exec vitest run --maxWorkers=4 --minWorkers=1` | 307 files, 4,271 tests: 4,270 passed and 1 failed, in 318 s. The failure is the same `campaignClaimNotice.test.ts` baseline as above. |

What these tests show:

- **Store.** [`portalCapacityStore.test.ts`](../packages/front-core/test/oxide/portalCapacityStore.test.ts): a failed read after a fresh read reports `lastWasFresh`, and so does a second failed read. A stale head, an unsupported answer or the stale age clears it.
- **Rule.** `fundingCapacity.test.ts`: under the connected-deposit rule, a failed read after a current shortfall, empty bucket, ceiling or decimals mismatch holds the deposit and shows the shortfall wording. A failed read after a fit, after a snapshot at the freshness limit, or after a snapshot that was not published as current stays unknown. Under the stricter default the result equals the front-core evaluation.
- **Transfer.** `fundingPreflight.test.ts` runs Greptile's sequence on a real store: a poll publishes an empty bucket, then the check's own read fails. The transfer stops for a DAI amount and for a conversion credit. It goes ahead after a fit, after a shortfall whose head was not current, and once the shortfall reaches the freshness limit.
- **Form.** `depositFromWalletModal.test.tsx`: for USDC and USDT, the empty-bucket line and the disabled action stay when the next read fails.
- **Earlier source.** Against the web wallet source of 6f6e482cb, the 4 new preflight and modal cases fail.

## Per-row deposits

OX-2209 moved the deposit surfaces from the pinned bridge to the row each token settles on. [Product decisions under test](#product-decisions-under-test) states the rules. The results below ran on branch `feat/v6-ox-2209`, based on `feat/v6`. They are unit evidence over a two-row fixture: DAI and USDC on a chain without the mainnet swap, each its own row, and a registration whose fee token is USDC.

| Claim | Evidence |
| --- | --- |
| A USDC row's deposit names no DAI: the fee reads in USDC, the drawer says each USDC credits 1 USDC less the fee, the maximum received is in USDC, and nothing calls it converted or swapped | [`depositScreenLimits.test.tsx`](../packages/web-wallet/test/features/deposit/depositScreenLimits.test.tsx) "a two-row table" |
| The wallet-funding form charges, quotes the fee and states the credit in USDC, and reads the USDC row's cap and capacity bucket | [`depositFromWalletModal.test.tsx`](../packages/web-wallet/test/features/deposit/depositFromWalletModal.test.tsx) "says a USDC row credits USDC" |
| A request paid in USDC states its fee in USDC on the USDC row's bucket | [`externalWalletPayLimits.test.tsx`](../packages/web-wallet/test/features/deposit/externalWalletPayLimits.test.tsx) "on a two-row table" |
| A just-sent USDC deposit and its detail sheet show the fee and the credit in USDC | [`sentDepositRecord.test.ts`](../packages/web-wallet/test/features/deposit/sentDepositRecord.test.ts) |
| A USDC deposit over its row's cap says so on the USDC row's cap, valued as 1 USDC to $1 | [`depositExitSheet.test.tsx`](../packages/web-wallet/test/features/deposit/depositExitSheet.test.tsx) "a USDC row's deposit" |
| A registration whose fee token is USDC asks for USDC with no swap line, in the sheet, the pay picker, the detail sheet and the terms rows | `registrationSheetCoverage.test.tsx`, `registrationPayPrompt.test.tsx`, `registrationDepositDetail.test.tsx`, [`depositRowCopy.test.tsx`](../packages/web-wallet/test/features/deposit/depositRowCopy.test.tsx) |
| Swap wording stays for the mainnet USDC and USDT, and the About limits note on converted credit shows only when a listed token is swapped | `depositAddressSheet.test.tsx`, `depositScreenLimits.test.tsx`, `aboutLimitsFacts.test.ts`, `aboutLimitsView.test.ts` |
| The deposit screen and the registration pay picker show loading until the tokens are read and an error with Retry after a failed read; the hook reads again on Retry and after its delay | `depositScreenLimits.test.tsx` "before the accepted tokens are read", `registrationPayPrompt.test.tsx`, [`depositTokensRead.test.tsx`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/05896d47c39edf9259129cdfc0ebffd9426e2592/packages/web-wallet/test/features/deposit/depositTokensRead.test.tsx) (deleted in [#3684](https://github.com/aztec-labs-eng/obsidion-wallet/pull/3684)) |
| New funding of a row reads that row's portal bucket | [`capacityStore.test.ts`](../packages/web-wallet/test/features/deposit/capacity/capacityStore.test.ts) |
| A recovery probes every row's token, the named one first, and the named token alone without the table; a manual sweep reads the swept token's row and scales a swap input into its row token's units | [`depositTokens.test.ts`](../packages/web-wallet/test/features/deposit/depositTokens.test.ts), [`sweepRow.test.ts`](../packages/web-wallet/test/features/deposit/sweepRow.test.ts) |

Fees and credits are shown in token units. No dollar-display profile flag exists on the branch.

The two sandbox criteria ran on the two-row sandbox (`pnpm sandbox:up`: DAI, the fee token, and sUSDS), through [`rowRecovery.qa.ts`](../packages/web-wallet/e2e/bridge/rowRecovery.qa.ts) (`pnpm exec playwright test --config playwright.qa.config.ts rowRecovery`). Both passed, with the preflight project, 9 of 9. The L1 wallet is an injected provider over an anvil dev account.

| Claim | Result |
| --- | --- |
| USDS, which has no row, sent to a wallet's deposit address is recovered from Settings, Recover a Deposit, to the connected wallet | Passed: the address holds no USDS afterwards and the wallet gained all of it |
| A deposit of sUSDS, the second row, is swept by hand from its detail sheet while the relayer is paused | Passed: the address holds no sUSDS afterwards and the sUSDS portal gained a positive amount below what was sent, the rest being the row's fee and tip |

## Main's tokens only

OX-2217 limits the generic deposit surfaces to the rows that credit Main. A row whose bridge a deployment feature binds in a role other than Main's, other than the fee token's row, is that feature's product row (the Sky feature's `sUsds` row credits Savings) and is offered only by its product's UI ([`sipa-deposits.md`](./bridge/sipa-deposits.md#rows-and-accepted-tokens)). The deposit picker, the wallet-funding form (which takes the picked token), the request pay sheet, the registration sheet, the About limits token list and the published-limit valuation read Main's tokens; the funding detection, the pre-broadcast, the claim, the manual sweep and the recovery still read every row.

| Claim | Evidence |
| --- | --- |
| Over a Sky manifest (sUSDS, then DAI the fee token) the policy offers DAI on Main and keeps sUSDS as the Sky feature's `sUsds` product row; a table no feature binds offers both; a plain row beside the feature's is offered; Sky's DAI stays on Main when another token pays the fees; the fee token's row stays on Main whatever binds it; on mainnet Main lists DAI, USDC and USDT and no product row | [`depositRows.test.ts`](../packages/front-core/test/oxide/depositRows.test.ts) |
| The wallet's token read offers only the fee token's row of a Sky manifest, while its funding and recovery lists still cover the product row; a plain second row is offered | [`depositTokens.test.ts`](../packages/web-wallet/test/features/deposit/depositTokens.test.ts) |
| About limits names and values only Main's tokens | [`aboutLimitsSheet.test.tsx`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/3508b04e92e4e43d22473c284605c6d0a875d3f4/packages/web-wallet/test/features/limits/aboutLimitsSheet.test.tsx) (deleted in [#3510](https://github.com/aztec-labs-eng/obsidion-wallet/pull/3510)) |

## Protocol runs

### Deposit capacity against real portals

[`packages/sdk/test/oxide/depositCapacity.sandbox.test.ts`](../packages/sdk/test/oxide/depositCapacity.sandbox.test.ts) deploys two portals of its own with small deposit buckets. The sandbox harness option `caps` in [`test/utils/tee/oxidePortalHarness.ts`](../packages/sdk/test/utils/tee/oxidePortalHarness.ts) passes the rate and ceiling to Oxide's `deployOxidePortal`; without it the bucket is unchanged. The test never warps the clock. It fails with a named error when the node or the L1 endpoint is unreachable, and the canonical SDK unit suite does not collect it.

```shell
cd packages/sdk
AZTEC_NODE_URL=http://127.0.0.1:28180 SANDBOX_L1_RPC_URL=http://127.0.0.1:28545 CI=true \
  pnpm exec vitest run --config vitest.sandbox.config.ts test/oxide/depositCapacity.sandbox.test.ts
```

Result at af2d741390, on the earlier base 00cde688f (the same test file is 57c4c528b on this branch): 7/7 passed in 180 s on a private Aztec 5.2.0 sandbox (chain 31337). The refill took 7 L2 blocks and 420 chain-seconds, from 21.2 to 63.2 DAI against 60 DAI required. Two earlier runs of the funded race also passed (6/6 each). At the validated head the two harness files (`oxidePortalHarness.ts`, `oxideTokenSandbox.ts`) are byte-identical to the run's. The test differs only in two case titles and one doc comment (cb3d98470). The Oxide pin and every protocol input the scenario uses are unchanged, so the run stands for this head.

| Case | Portal |
| --- | --- |
| The capacity reader matches the deployed bucket at one block | zero rate |
| A first sweep one atomic unit over the free capacity reverts on chain, the SIPA keeps its funds, and the capacity read at the attempt's block is short. The classifier returns no cap kind, because Multicall3 replaces the portal's revert data. | zero rate |
| A sweep of exactly the free capacity empties the bucket | zero rate |
| A direct sweep of a deployed SIPA reports `global-limit` on an empty bucket and `tx-limit` over the operation cap | zero rate |
| A withdrawal completes while the bucket is empty, and neither it nor new blocks refill the bucket | zero rate |
| A full bucket refuses the ceiling plus one atomic unit | positive rate |
| A deposit that fit when funded is blocked by competing usage and keeps its funds; after chain progress refills the bucket, the same sweep succeeds and the credit is observed on L2 | positive rate |

### Sponsorship summary against a real ClaimFPC (superseded)

Superseded historical evidence. This run exercised a ClaimFPC summary utility that the stack no longer adds: the stack changes no Noir contract, and the allowance comes from the existing `has_subscription`, `get_subscription_uses` and `get_config` reads. The receipt keeps its identity below.

[`packages/sdk/test/fpc/claimFpc/allowanceSummary.sandbox.test.ts`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/248e663c331af6a4aca0d1a68993f6fe7a44c1ab/packages/sdk/test/fpc/claimFpc/allowanceSummary.sandbox.test.ts) (at 248e663c33) ran on the same private sandbox, with its own fixtures and no clock warp or reset:

```shell
cd packages/sdk
AZTEC_NODE_URL=http://127.0.0.1:28180 SANDBOX_L1_RPC_URL=http://127.0.0.1:28545 CI=true \
  pnpm exec vitest run --config vitest.sandbox.config.ts test/fpc/claimFpc/allowanceSummary.sandbox.test.ts
```

Result at ULT-1150 da841b7e0d: 4/4 passed in 61 s. The test, `claimFpcAllowance.ts`, `ClaimFPC.ts` and the `claim_fpc` contract tree are byte-identical at the accepted ULT-1150 head 5ffc1b1cce and at this head. The ClaimFPC artifact's source identities and 39 file hashes match this head.

## Validation matrix

### Amount boundaries

| Case | Kind | Evidence |
| --- | --- | --- |
| $2,500 gross passes and one supported unit above fails, for deposits and withdrawals, in 6- and 18-decimal units; a token matched only by symbol has no valuation | Unit | [`amountLimits.test.ts`](../packages/front-core/test/services/limits/amountLimits.test.ts); web-wallet `depositFromWalletModal.test.tsx`, `withdrawToWalletModal.test.tsx`, `depositValuation.test.ts`, `sipaFundingTx.test.ts` |
| `TX_AMOUNT_CAP` at 2,583 and one base unit above, on net credit and separately from the USD limit | Unit | `amountLimits.test.ts`; sdk `test/services/sipa/sipaClaim.test.ts`; web-wallet `sipaSweep.test.ts` |
| A 5,000 balance gives MAX 2,500; 2,500.01 shows one line, "Over the $2,500 limit", with "Use maximum ($2,500)" | Unit, Capture | `withdrawToWalletModal.test.tsx`; `withdraw-limits` at both sizes |
| USDC one cent over: one line, "Over the $2,500 limit", with "Use maximum ($2,499.65)", and the disabled action in view; Enter on Use maximum clears the limit | Capture | `limits-usdc-over` at both sizes |
| Compact limit lines: "Min $1 · Max sent: $2,500 incl. fees" on the deposit amount, "Min $1 · Max from balance: $2,500 incl. fees" on the withdrawal, "Deposit limit: $2,500 incl. fees" under the address and the QR. At 390x667 the amount, the complete QR and the withdrawal after MAX each fit without scrolling (sheet client height equals scroll height). | Unit, Capture | ULT-1151 component tests; screenshot gallery run `compact` |
| Superseded on 2026-09-29: connected USDC or USDT with no conversion-credit quote stayed paused | Unit, Capture | At 084742c597: [`fundingCapacity.test.ts`](../packages/web-wallet/test/features/deposit/capacity/fundingCapacity.test.ts) "blocks a conversion route whose credit is unknown, even with a full bucket"; `limits-usdc-over` (the status read "Capacity can't be checked for USDC deposits right now.") |
| Connected USDC or USDT with no conversion-credit quote: no capacity line, and Deposit funds is available once the other gates pass | Unit, Capture | [Unknown capacity on connected deposits](#unknown-capacity-on-connected-deposits) |
| Exact UI minimum; the fee floor at and below | Unit | 1145 modal tests; `processingCopy.test.ts`, `depositExitSheet.test.tsx` |

### Shared-capacity boundaries

| Case | Kind | Evidence |
| --- | --- | --- |
| Reader at one block; zero capacity kept as a value | Sandbox, Unit | protocol run; [`portalCapacity.test.ts`](../packages/sdk/test/oxide/portal/portalCapacity.test.ts) |
| One atomic unit short; exactly enough; empty bucket; zero rate | Sandbox | protocol run |
| Operation cap on a direct sweep | Sandbox, Unit | protocol run; [`portalCapError.test.ts`](../packages/sdk/test/oxide/portal/portalCapError.test.ts) |
| Full bucket refuses the ceiling plus one | Sandbox | protocol run |
| Ceiling below the requested amount: no wait is offered | Unit, Upstream | [`portalCapacityEligibility.test.ts`](../packages/front-core/test/oxide/portalCapacityEligibility.test.ts) "never offers a wait for an amount above the bucket ceiling"; Oxide `l1-contracts/test/core/Caps.t.sol` (`test_rateAccrual_capsAtGlobalLimit`, `test_markUsage_revertsWhenOverGlobalLimit`) |
| Less than one maximum operation (low); the 2,000 / 500 shortfall | Unit | `portalCapacityEligibility.test.ts`; `fundingCapacity.test.ts` |
| Refill estimate at a positive rate | none | Not available. Estimates stay unsupported until the Oxide refill helper lands and the pin is updated. The unit tests show that no estimate is invented. |

### Freshness and races

| Case | Kind | Evidence |
| --- | --- | --- |
| Slow or failed read (20 s deadline), stale age, stale head, late response for a previous key, foreground resume | Unit | [`portalCapacityStore.test.ts`](../packages/front-core/test/oxide/portalCapacityStore.test.ts) |
| Superseded on 2026-09-29 for connected deposits: device clock far ahead, the read looks old, Check again is offered and funding stays paused | Unit, Capture | At 084742c597: `portalCapacityStore.test.ts`; `limits-clock-ahead` at both sizes asserted the Check again control and the disabled Deposit funds action. The diagnostic copy was shown only in its screenshot. |
| Device clock far ahead: the read looks old, so capacity is unknown; the connected deposit form says nothing and Deposit funds stays available | Unit, Capture | `portalCapacityStore.test.ts`, `fundingCapacity.test.ts`; `limits-clock-ahead` at d50ccd08ef |
| A read fails right after a current shortfall or empty bucket: the connected deposit stays held until that reading reaches the freshness limit | Unit | `portalCapacityStore.test.ts`, `fundingCapacity.test.ts`, `fundingPreflight.test.ts`, `depositFromWalletModal.test.tsx` at 1a4ea7041d |
| Capacity consumed before confirmation: no transfer | Unit | `fundingCapacity.test.ts`, `fundDeposit.test.ts` |
| Capacity consumed after the transfer: a wait, not a failed transfer | Sandbox, Unit, Capture | protocol run (positive rate); [`sipaProcessingReason.test.ts`](../packages/front-core/test/oxide/sipaProcessingReason.test.ts); `depositProcessingAgreement.test.ts`; `deposit-processing-blocked`, `deposit-processing-fresh` |
| A deposit's original portal differs from the active one; an original identity that cannot be read stays unknown, with no fallback to the active bucket | Unit, Capture | [`sipaProcessingObserver.test.ts`](../packages/front-core/test/oxide/sipaProcessingObserver.test.ts); `limits-keyboard-retry-recover` (failed original-portal lookup; Enter on Check again in About limits resolves the original bucket at 700 DAI while the active bucket is empty) |
| An earned registration is held by its original portal's bucket, not the active one | Capture | `limits-registration-origin`, with the original portal at 0 DAI and the active bucket at 48,250 DAI. The held action shows "Waiting for network capacity", the funds line, its info button and Check again. The funding panel on the same card reads "This payment needs 0.65 DAI; 0 DAI is available now." About limits opened from the wait's info button reads "This deposit needs 0.65 DAI; 0 DAI of network capacity is available now." and is asserted fresh. Neither the panel nor the details show 48,250. |

### Routes and entry points

| Case | Kind | Evidence |
| --- | --- | --- |
| Connected browser | Unit, Capture | `fundingCapacity.test.ts`, `depositFromWalletModal.test.tsx`; `deposit` |
| Desktop hand-off; an approved send with no hash holds new funding | Unit, Capture | [`depositSendUnresolved.test.tsx`](../packages/web-wallet/test/features/deposit/depositSendUnresolved.test.tsx), front-core's `unresolvedSends.test.ts`, `desktopBridge.test.ts`; `deposit-desktop-unresolved` at both sizes, `deposit-desktop-unresolved-funded`. The capture gateway saves the hold at the helper's approval (`beforeApprove` with the send's submission id), in the real bridge's order, which [`flowCaptureFixtures.test.ts`](../packages/web-wallet/test/dev/flowCaptureFixtures.test.ts) checks |
| Plain address, QR and one-time warning | Unit, Capture | front-core `addressLimits.test.ts`; web-wallet `depositScreenLimits.test.tsx`, `oneTimeAddressWarning.test.tsx`; `test/browser/qrSheets.browser.mjs` (6 viewports, ULT-1148) |
| Fixed and open requests; a fixed request is never reduced; embedded address unproven | Unit, Capture | `externalWalletPayLimits.test.tsx`, `requestLandingScreen.test.tsx`; screenshot gallery run `request` (an accountless visitor opens the limit line's info; capacity is unavailable for the embedded address, with no Check again) |
| Registration funding | Unit, Capture | `registrationDepositDetail.test.tsx`, `registrationDepositPrompt.test.tsx`, `registrationSheetCoverage.test.tsx`, `registrationRefundRestart.test.ts`; `limits-registration-origin`, `registration-earned-blocked` |
| Conversion routes | Unit, Capture | `depositValuation.test.ts`, `fundingCapacity.test.ts`; `limits-usdc-over` |

### Pending deposits and exits

| Case | Kind | Evidence |
| --- | --- | --- |
| A cap error is classified on a direct sweep; a first-sweep Multicall3 batch gives no cap kind | Sandbox, Unit | protocol run; `portalCapError.test.ts` |
| Unknown relayer delay; enough capacity but no sweep | Unit, Capture | `sipaProcessingReason.test.ts`; `deposit-processing-fresh` |
| Over-cap recovery (no timer), fee-floor top-up, missing recovery details | Unit, Capture | `depositExitSheet.test.tsx`, `processingCopy.test.ts`, `sipaSweep.test.ts`; `limits-keyboard-retry-recover` opens the recovery sheet of a 4,200 DAI deposit ("Waiting won't change this.") |
| A confirmed capacity blocker offers recovery alone: Recover opens the recover-only sheet, with no sweep | Unit, Capture | `depositExitOffer.test.ts`, `depositExitSheet.test.tsx`; `deposit-processing-blocked` at a3430c8d03 |
| An open recovery-only sheet offers the sweep once a newer read clears the capacity blocker; a deposit no sweep can move stays recovery-only | Unit, Capture | `depositExitSheet.test.tsx`; `deposit-recovery-reveal` at 2e49c04c29 |
| Recovery stays available when capacity reads fail; the recovery and sweep race | Unit | `sipaProcessingReason.test.ts` (the manual-sweep gate); recovery eligibility is unchanged |
| A capacity-blocked sweep is not promised to process by itself | Source, Unit | the pinned Oxide relayer drops an operation after 10 reverted simulations; 1149 processing copy tests. Production relayer settings were not verified. |

### Sponsorship

| Case | Kind | Evidence |
| --- | --- | --- |
| The allowance comes from the existing ClaimFPC reads `has_subscription`, `get_subscription_uses` and `get_config`: not started, uses left, renewal status unknown (no stored uses on a renewing rail), a rail that never renews with none left, and a failed read. No renewal date or countdown is shown, and only a never-renewing rail with none left refuses a sponsored action | Unit, Capture | sdk [`claimFpcAllowance.test.ts`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/05cc449b72775aa1a8be37bce7416acdb503d7e5/packages/sdk/test/services/claimFpc/claimFpcAllowance.test.ts) (deleted in [#3186](https://github.com/aztec-labs-eng/obsidion-wallet/pull/3186)); front-core `test/sponsorship`; web-wallet `sponsoredAllowanceView.test.ts`, `sponsoredActionGate.test.tsx`, `useSponsoredAllowance.test.tsx`, `readSponsoredAllowance.test.ts`, `aboutLimitsFacts.test.ts`; screenshot gallery run `sponsorship` at f7fc9bc111 |
| Settings shows the allowance as "42 left", "Not started", "Unknown", "0 left" or "Unavailable". The row opens the shared sheet on sponsorship, whose status reads "42 sponsored transactions left", "Sponsored transactions not started yet", "Renewal status unknown" or "No sponsored transactions left", and Check again recovers a failed read. The not-started state has unit evidence only | Unit, Capture | [`settingsLimitsRow.test.tsx`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/c7f51d5d3267b1a7b6075531b514670ec49874ec/packages/web-wallet/test/ui/settings/settingsLimitsRow.test.tsx) (deleted in [#3507](https://github.com/aztec-labs-eng/obsidion-wallet/pull/3507)), `aboutLimitsSheet.test.tsx`, [`aboutLimitsView.test.ts`](../packages/web-wallet/test/features/limits/aboutLimitsView.test.ts); screenshot gallery runs `sponsorship` at f7fc9bc111 and `limits` (four sizes) at 5ec7f5c213 |
| Account change clears the allowance state | Unit | front-core sponsorship tests |
| Help and sheet states, settled and scrolled | Unit, Capture | `aboutLimitsView.test.ts`, `aboutLimitsContent.test.tsx`, `aboutLimitsCapacity.test.tsx`, `aboutLimitsSheet.test.tsx`; screenshot gallery runs `limits` (four sizes) and `sponsorship` |

### Accessible behavior

| Case | Kind | Evidence |
| --- | --- | --- |
| The reason sits next to the disabled action | Unit, Capture | component tests; `withdraw-limits`, `limits-usdc-over`; `limits-clock-ahead` at 084742c597 (its current plan shows no capacity reason) |
| Keyboard: Enter activates the focused Use maximum, Withdraw funds, Check again and Recover controls. The plans focus each control before pressing Enter, so Tab-order reachability is not captured. | Capture | `withdraw-limits`, `limits-usdc-over`, `limits-keyboard-retry-recover` |
| No color-only warning; no per-second countdown announcement | Unit | help tests (polite status, state label only); no countdown exists while estimates are unsupported |
| QR limits readable at phone size | Capture | qrSheets, 6 viewports |
| Info buttons open the shared sheet on the caller's topic by click; Escape closes it and returns focus to the opener | Unit, Capture | `aboutLimitsSheet.test.tsx`; screenshot gallery runs `compact`, `limits` and `request` |

### Success criteria

| Criterion | Evidence |
| --- | --- |
| A limit is visible before funding | the compact limit line on the amount, the address, the QR and the request, each with an info button; the capacity line whenever capacity affects the action |
| No reservation or reset promise | help copy tests ("does not reset at midnight"); funding and processing copy tests |
| The user knows where pending funds are | processing reasons; the protocol run shows the funds stay at the SIPA until the sweep |
| A supported next action is offered | Use available amount and Check again; the manual-sweep gate and recovery; Use maximum |

## Capture runs

Each plan ran once per viewport, into a new output directory, with the harness blocking external traffic:

```shell
cd packages/web-wallet
PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright pnpm ui:capture \
  --plan scripts/ui-capture/plans/flows/<plan>.json --port 4680 --viewport <size> --output-dir <new directory>
```

Every run below exited 0 with `ok: true`, a clean tree and no verification errors, on the compact presentation. Plans are in [`packages/web-wallet/scripts/ui-capture/plans/flows/`](../packages/web-wallet/scripts/ui-capture/plans/flows/). `packages/web-wallet/src` is the same tree at e275f671c1 and 084742c597; between them only the `limits-keyboard-retry-recover` and `limits-registration-origin` plans changed, and both ran at 084742c597.

| Plan | Viewport, steps and source |
| --- | --- |
| `withdraw` | 390x844 20/20 (e275f671c1) |
| `withdraw-retry` | 390x844 19/19 (e275f671c1) |
| `withdraw-post-signing-failure` | 390x844 20/20 (e275f671c1) |
| `withdraw-swap` | 390x844 20/20 (e275f671c1) |
| `withdraw-quote-states` | 390x844 29/29 (e275f671c1) |
| `withdraw-unavailable` | 390x844 8/8 (e275f671c1) |
| `withdraw-limits` | 1280x832 23/23 (084742c597); 390x844 23/23 (084742c597) |
| `deposit` | 390x844 19/19 (084742c597) |
| `deposit-desktop-unresolved` | 1280x832 22/22 (084742c597); 1440x1000 22/22 (084742c597); 390x844 22/22 (e275f671c1) |
| `deposit-desktop-unresolved-funded` | 390x844 15/15 (e275f671c1) |
| `conversations` | 390x844 27/27 (084742c597) |
| `limits-usdc-over` | 1280x832 16/16 (084742c597); 390x844 16/16 (084742c597) |
| `limits-clock-ahead` | 1280x832 9/9 (084742c597); 390x667 9/9 (084742c597) |
| `limits-keyboard-retry-recover` | 1280x832 13/13 (084742c597); 390x844 13/13 (084742c597) |
| `limits-registration-origin` | 1280x832 17/17 (084742c597); 390x844 17/17 (084742c597) |
| `registration-earned-blocked` | 390x844 8/8 (084742c597) |
| `deposit-processing-blocked` | 390x844 14/14 (084742c597) |
| `deposit-processing-fresh` | 390x844 9/9 (084742c597) |

On 2026-09-29 the `limits-usdc-over` and `limits-clock-ahead` plans changed for the connected-deposit rule. The rows above ran the earlier plans. The runs of the current plans are under [Unknown capacity on connected deposits](#unknown-capacity-on-connected-deposits).

The review galleries were refreshed with the same runner and guard at 084742c59757e27c9c9fcfcbf40cba9051faf72f. The runs used the five plans as first committed at f8a9ea3f4b2a20bb5bab169720f551b49c28165c; each link below opens that exact file, and its full sha256 equals the hash in each run's receipt, whose recorded steps equal the file's steps. The plans were committed after the captures, so 084742c597 does not contain them, and they were not run again from the committed copies. The current files in [`packages/web-wallet/scripts/ui-capture/plans/limits-gallery/`](../packages/web-wallet/scripts/ui-capture/plans/limits-gallery/) were later updated in place: `limits.json` and `sponsorship.json` use the current sponsorship states.

| Plan | sha256 | Scenario and bootstrap | Routes and fixture queries |
| --- | --- | --- | --- |
| [`limits.json` at f8a9ea3f4b](https://github.com/aztec-labs-eng/obsidion-wallet/blob/f8a9ea3f4b2a20bb5bab169720f551b49c28165c/packages/web-wallet/scripts/ui-capture/plans/limits-gallery/limits.json) | `2db58767c3c843a5fa351cb04b221e23ddb39cc1a11d09de75b950726623502f` | activity, `/?demo=activity` | `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=available`; `/settings?flowFixture=success&capacityFixture=low&allowanceFixture=exhausted`; `/settings?flowFixture=success&capacityFixture=unavailable&allowanceFixture=unavailable`; `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=retry`; `/deposit?flowFixture=success&capacityFixture=fits&allowanceFixture=available` |
| [`request.json` at f8a9ea3f4b](https://github.com/aztec-labs-eng/obsidion-wallet/blob/f8a9ea3f4b2a20bb5bab169720f551b49c28165c/packages/web-wallet/scripts/ui-capture/plans/limits-gallery/request.json) | `ff0bc6e2cdc395db31f9e811766b4afbe5b33cc4de31f6bbe63903b27a0d1b80` | onboarding, `/request?demo=onboarding&flowFixture=success&flowEntry=request` | none; the bootstrap is the page |
| [`sponsorship.json` at f8a9ea3f4b](https://github.com/aztec-labs-eng/obsidion-wallet/blob/f8a9ea3f4b2a20bb5bab169720f551b49c28165c/packages/web-wallet/scripts/ui-capture/plans/limits-gallery/sponsorship.json) | `54b2bee31ac12681bcd401dc663aba31fe9daac144a24cb984a94db9dde1281a` | activity, `/?demo=activity` | `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=available`; `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=exhausted`; `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=legacy-exhausted`; `/settings?flowFixture=success&capacityFixture=fits&allowanceFixture=retry` |
| [`qr-scroll.json` at f8a9ea3f4b](https://github.com/aztec-labs-eng/obsidion-wallet/blob/f8a9ea3f4b2a20bb5bab169720f551b49c28165c/packages/web-wallet/scripts/ui-capture/plans/limits-gallery/qr-scroll.json) | `3a0d2a582ad0b0e6fa3017280dc41095159e936438fd2aa56226ad699613f4d0` | activity, `/?demo=activity` | `/deposit?flowFixture=success` |
| [`compact.json` at f8a9ea3f4b](https://github.com/aztec-labs-eng/obsidion-wallet/blob/f8a9ea3f4b2a20bb5bab169720f551b49c28165c/packages/web-wallet/scripts/ui-capture/plans/limits-gallery/compact.json) | `3f8cb9479e17060da493678dfacab4cd85ec036daf0d35bc019ee0e66b6ed70b` | activity, `/?demo=activity` | `/deposit?flowFixture=success&capacityFixture=fits&allowanceFixture=available`; `/withdraw?flowFixture=success&balanceFixture=5000&allowanceFixture=available` |

Every run used the runner defaults: dark color scheme, fixture time 2026-09-01T12:00:00.000Z, no safe-area override and external traffic blocked. Each ran on port 4680 with a new output directory. The receipts are under `/tmp/ult-1144-ui-refresh-20260926/evidence/`. Runs under `runs-084742c59-r2` repeated an earlier attempt after the plans were changed to scroll the Settings row into view and to wait for the settled allowance; the earlier attempts are kept and not cited.

| Run | Plan | Viewport | Steps | Receipt |
| --- | --- | --- | --- | --- |
| `limits` | `limits.json` | 390x844 | 55/55 | `runs-084742c59-r2/limits-390x844/report.json` |
| `limits-short` | `limits.json` | 390x667 | 55/55 | `runs-084742c59-r2/limits-short-390x667/report.json` |
| `limits-large` | `limits.json` | 402x879 | 55/55 | `runs-084742c59-r2/limits-large-402x879/report.json` |
| `limits-desktop` | `limits.json` | 1440x1000 | 55/55 | `runs-084742c59/limits-desktop-1440x1000/report.json` |
| `request` | `request.json` | 390x844 | 13/13 | `runs-084742c59/request-390x844/report.json` |
| `sponsorship` | `sponsorship.json` | 390x844 | 40/40 | `runs-084742c59-r2/sponsorship-390x844/report.json` |
| `qr-scroll` | `qr-scroll.json` | 390x667 | 15/15 | `runs-084742c59/qr-scroll-390x667/report.json` |
| `compact` | `compact.json` | 390x667 | 55/55 | `runs-084742c59-r2/compact-390x667/report.json` |

084742c597 was later rewritten by restacks of this branch, so a fresh clone may not contain it. The captures loaded the objects below. Compare them on any checkout with `git rev-parse HEAD:<path>`:

| Path | Object at 084742c597 |
| --- | --- |
| `packages/web-wallet/src` | `4101da8d42b94c2cb3b9c4c004ee1644ed210590` |
| `packages/web-wallet/scripts/ui-capture/fixtures` | `28b1b93260bb1f33449b0c5134033265b9a17919` |
| `packages/web-wallet/scripts/ui-capture/capture.mjs` | `8fae2d9e5acab00b45927d45a0ffaec50a663cfc` |
| `packages/web-wallet/scripts/ui-capture/capture-support.mjs` | `4d8f05d4ca782b16c65dda475ec9fed2fd2ff808` |
| `packages/web-wallet/scripts/ui-capture/plan.mjs` | `38d37eb617304dd4c1459344549dd545196594ec` |
| `packages/web-wallet/scripts/ui-capture/server.mjs` | `bd81d9e39401959b850b8518e2ce9664d1d65996` |
| `packages/web-wallet/scripts/ui-capture/flow-fixtures.mjs` | `eab0b56f5953f005e5707faa3de52636b6f1f6e9` |
| `packages/web-wallet/scripts/ui-capture/output.mjs` | `8f2f784047c3e9d08f705905d4d738ce27d29e39` |
| `packages/web-wallet/scripts/ui-capture/camera.mjs` | `42b6f4e2740fcd4630e12af5073c368ed6d95399` |
| `packages/web-wallet/scripts/ui-capture/video.mjs` | `086fdab7fb85da1865b61eba26e81fd9670c7c0b` |
| `packages/web-wallet/scripts/ui-capture/profile-fixture.mjs` | `137290db67f0b6ff7ddfa43a07222d05a9b72371` |
| `packages/web-wallet/package.json` | `ae18d797c6b4b6383b07ed7e1eab602d02efc2b3` |
| `packages/front-core` | `f38db378c9f0df54075bf013f1249578fd902b6c` |
| `packages/sdk` | `53fa9de2b2474699836b5bb49755f0b9f68e2ef1` |
| `packages/core` | `a0e1388976ba3e8fa8cf90ff1f4dac6bf154fcb9` |
| `packages/contracts` | `cfb02096c2a5d9a6fad9e8f6f51dcf44d0b9ef74` |
| `pnpm-lock.yaml` | `f6b2236ed91b00c9b9a6827980c8a47499be9e4a` |

To rerun these captures, take the plans from f8a9ea3f4b and pass them by absolute path (from the repository root). On a checkout whose objects all match the table above, they run with the same wallet source, fixtures and runner:

```shell
mkdir -p /tmp/limits-gallery
for p in limits request sponsorship qr-scroll compact; do
  git show f8a9ea3f4b2a20bb5bab169720f551b49c28165c:packages/web-wallet/scripts/ui-capture/plans/limits-gallery/$p.json > /tmp/limits-gallery/$p.json
done
cd packages/web-wallet
PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright pnpm ui:capture \
  --plan /tmp/limits-gallery/<plan>.json --port 4680 --viewport <size> --output-dir <new directory>
```

Use each row's plan and viewport. Where 084742c597 itself is available, the same plan files run on a checkout of it; prepare that checkout like any other, including the contract artifacts (see Build and environment):

```shell
git worktree add ../wallet-084742c597 084742c59757e27c9c9fcfcbf40cba9051faf72f
cd ../wallet-084742c597/packages/web-wallet
PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright pnpm ui:capture \
  --plan /tmp/limits-gallery/<plan>.json --port 4680 --viewport <size> --output-dir <new directory>
```

A new run is evidence for its own checkout. It does not replace the receipts above.

### Runs after the review corrections

These four runs used source a3430c8d03a6a76fadc404030fc4ed6fceb20efa, on the corrected parent 2aab57daf3. The same runner, fixture time and guard applied, with no video. Each has `ok: true`, zero external, proxy, socket, redirect, request, page, console and verification errors, and no horizontal overflow. The receipts are under `/tmp/ult-1144-orchestration-20260925/greptile-20260926/captures/`.

| Plan | Viewport | Steps | Plan sha256 | Receipt |
| --- | --- | --- | --- | --- |
| `deposit-processing-blocked` | 390x844 | 15/15 | `39bcd53dd40dd779d7cacc0cc6af0a98d76a034e58f613f185c9dd0f3e6f0701` | `runs-a3430c8d0/recovery-390x844/report.json` |
| `deposit-desktop-unresolved` | 1440x1000 | 22/22 | `134c875a80d4bdb2facfeda49bec57894242ef1ec58dedf58de6b731a656b09a` | `runs-a3430c8d0/desktop-1440x1000/report.json` |
| `deposit-desktop-unresolved-funded` | 390x844 | 15/15 | `34dba212602f4271042882f8d93964ab65f80c6fe8dd84070279ff8bed42a424` | `runs-a3430c8d0/deposit-desktop-unresolved-funded-390x844/report.json` |
| `limits-keyboard-retry-recover` | 390x844 | 13/13 | `c66e1bb6c6244e96247edaee99c2f6bd7a59781cfbd11343303b50da95de6388` | `runs-a3430c8d0/retry-390x844/report.json` |

- **`deposit-processing-blocked`:** Recover now opens the recover-only sheet. Its exit and connected-wallet screenshots changed, and the gallery images `recovery/04` and `recovery/05` are replaced by them. Its first three screenshots are pixel-identical to the earlier gallery images.
- **`deposit-desktop-unresolved`:** its four screenshots match the earlier gallery images, apart from 16 background pixels in the header strip that differ by at most 4 per channel (recorded by the comparison in the manifest).
- **`limits-keyboard-retry-recover`:** pixel-identical to the earlier gallery images.
- **`deposit-desktop-unresolved-funded`:** a regression check that the late transfer still ends the hold.
- **Earlier receipts:** the rows above keep their recorded heads.

### Runs on the round-two base

These runs used the same runner, fixture time and guard, with no video, on parent 6bcd5c0f9b. Each has `ok: true`, zero external, proxy, socket, redirect, request, page, console and verification errors, and no horizontal overflow. The receipts, image hashes and comparisons are under `/tmp/ult-1144-orchestration-20260925/greptile-20260928-round2/1152-final-evidence/`.

| Plan | Viewport | Steps | Source | Plan sha256 |
| --- | --- | --- | --- | --- |
| `deposit-processing-blocked` | 390x844 | 15/15 | 77e1141e02 | `39bcd53dd40dd779d7cacc0cc6af0a98d76a034e58f613f185c9dd0f3e6f0701` |
| `deposit-desktop-unresolved` | 1440x1000 | 22/22 | 77e1141e02 | `134c875a80d4bdb2facfeda49bec57894242ef1ec58dedf58de6b731a656b09a` |
| `deposit-desktop-unresolved-funded` | 390x844 | 15/15 | 77e1141e02 | `34dba212602f4271042882f8d93964ab65f80c6fe8dd84070279ff8bed42a424` |
| `deposit-recovery-reveal` | 390x844 | 17/17 | 2e49c04c29 | `35775443c9b0c97922dfc5badf41737dc4091c13889e98e5070cda5183331ba2` |

- **Later commits:** 97b835df5a and 2e49c04c29 change only the `clears` capacity fixture, its test and the reveal plan. They do not change what the three 77e1141e02 runs render, because none of those runs uses `clears` or presses a capacity Check again.
- **Recovery and funded runs:** pixel-identical to the 2026-09-26 runs above.
- **Desktop run:** matches the gallery images apart from the same 16 header-background pixels, which move between runs. No gallery image changes.
- **`deposit-recovery-reveal`:** new evidence.
  - Recover opens the recovery-only sheet against an empty bucket.
  - The reason's Check again reads capacity, and the open sheet then offers Sweep now.
  - The 4,200 DAI deposit stays recovery-only.
- **Two earlier reveal attempts failed and are kept with their receipts:**
  - The first found that the frozen capture clock gave the cleared read the same time as the blocker, which a read must follow to clear it.
  - The second asserted the wrong copy for the 4,200 DAI sheet.

### Runs on the no-Noir base

The sponsorship revision reads the allowance only from existing ClaimFPC utilities and changes no Noir contract. These runs are on parent 5168963664, with the same runner, fixture time and guard, and no video. Each has `ok: true`, zero external, proxy, socket, redirect, request, page, console and verification errors, and no horizontal overflow. The receipts, the image mapping and the inspection verdicts are under `/tmp/ult-1144-orchestration-20260925/no-noir-sponsorship-20260928/`.

| Plan | Viewport | Steps | Source | Plan sha256 |
| --- | --- | --- | --- | --- |
| `sponsorship` | 390x844 | 43/43 | f7fc9bc111fb4103d262719e72dc6c3e26fadeca | `36641f14bc96786d2cddf5ce0300c6254367dba9edd2f23fd8df8dc264b66dfe` |
| `limits-keyboard-retry-recover` | 390x844 | 13/13 | f7fc9bc111fb4103d262719e72dc6c3e26fadeca | `c66e1bb6c6244e96247edaee99c2f6bd7a59781cfbd11343303b50da95de6388` |
| `limits-registration-origin` | 390x844 | 17/17 | f7fc9bc111fb4103d262719e72dc6c3e26fadeca | `6ec5bc8bc7fe848d1fb3d0ad10a4d35fffc0c9d9581f3d6c75c0c2ccebb689b3` |
| `limits` | 390x667 | 55/55 | 5ec7f5c213f12915419200747d71473d56d0b8b1 | `5d3794991c6b0dc70a5938983e754aa52ea5b66df28a1e5f93be8188721dfb35` |
| `limits` | 390x844 | 55/55 | 5ec7f5c213f12915419200747d71473d56d0b8b1 | `5d3794991c6b0dc70a5938983e754aa52ea5b66df28a1e5f93be8188721dfb35` |
| `limits` | 402x879 | 55/55 | 5ec7f5c213f12915419200747d71473d56d0b8b1 | `5d3794991c6b0dc70a5938983e754aa52ea5b66df28a1e5f93be8188721dfb35` |
| `limits` | 1440x1000 | 55/55 | 5ec7f5c213f12915419200747d71473d56d0b8b1 | `5d3794991c6b0dc70a5938983e754aa52ea5b66df28a1e5f93be8188721dfb35` |

- **Superseded:** the first `limits` runs at f7fc9bc111 (plan `acff5bd9b2a906ebbed67b99c60cf9a3e36bd89d4d5bd7dba22b636b919a92f8`, in `captures/`) hovered the sponsorship status line, which on the desktop viewport showed only that line. 5ec7f5c213 scrolls the sheet to its end instead. The current runs are in `captures-r2/`.
- **Scroll offset:** the hover before `03-low-capacity` and `06-retry-settled` lands at a timing-dependent offset. Every such frame still shows the state its caption names.
- **Mapping:** 85 placements across #2002, #2004, #2006, #2007 and #2008. 35 get a new image (31 unique PNGs), 16 are byte-identical to their published image, and 34 are out of scope. The desktop `01` and `09` frames differ from their published bytes only by header-strip noise and are replaced so every desktop placement comes from one run.
- **Consolidation:** the former used-up and older-contract examples become one renewal-unknown pair. The older-contract slots in #2006 show the never-renewing spent pair ("0 left", "No sponsored transactions left").
- **Not recaptured:** frames with no sponsorship status, row value or renewal wording.

### Runs on next 344a976cf

These runs used source 0b71c1187cfd398361fb91bdd6078c4358c8057a, with the same runner, fixture time and guard, and no video. Each plan file is byte-identical to the one in its earlier receipt. Each run has `ok: true`, zero external, proxy, socket, redirect, request, page, console and verification errors, and no horizontal overflow.

| Plan | Viewport | Steps | Plan sha256 |
| --- | --- | --- | --- |
| `deposit-desktop-unresolved` | 1440x1000 | 22/22 | `134c875a80d4bdb2facfeda49bec57894242ef1ec58dedf58de6b731a656b09a` |
| `deposit-desktop-unresolved-funded` | 390x844 | 15/15 | `34dba212602f4271042882f8d93964ab65f80c6fe8dd84070279ff8bed42a424` |
| `deposit-recovery-reveal` | 390x844 | 17/17 | `35775443c9b0c97922dfc5badf41737dc4091c13889e98e5070cda5183331ba2` |
| `deposit-processing-blocked` | 390x844 | 15/15 | `39bcd53dd40dd779d7cacc0cc6af0a98d76a034e58f613f185c9dd0f3e6f0701` |
| `limits-registration-origin` | 390x844 | 17/17 | `6ec5bc8bc7fe848d1fb3d0ad10a4d35fffc0c9d9581f3d6c75c0c2ccebb689b3` |
| `compact` | 390x667 | 55/55 | `3f8cb9479e17060da493678dfacab4cd85ec036daf0d35bc019ee0e66b6ed70b` |
| `request` | 390x844 | 13/13 | `ff0bc6e2cdc395db31f9e811766b4afbe5b33cc4de31f6bbe63903b27a0d1b80` |

- **Unchanged frames:** 6 of the 33 are pixel-identical to their earlier receipts: `limits-registration-origin` and `request`.
- **Changed frames:** the other 27 differ only by next's changes and the ULT-1151 sizing:
  - the viewport-sized background glow (#2042) and the phone page inset (#2029);
  - one state word per status (#2000), for example "Receiving" for a deposit waiting for capacity;
  - dollar amounts and the "USD" withdrawal pill (#2046, `compact` frames 10–12);
  - the line-height info button from ULT-1151.
- **Resolved fixture:** the desktop pair confirms the capture fixture resolution. After "Start a new deposit" the next pooled address is `0x2222…2222`, beside next's `addressPublished`.
- **Receipt:** `rebase-next-20260928/1152-captures/receipt.json` records each frame's path, sha256, old frame and pixel change, and inspection verdict.

## Full web-wallet suite

```shell
cd packages/web-wallet && pnpm exec vitest run --maxWorkers=4 --minWorkers=1
```

Result at 2c8b9983b4, before the ULT-1151 presentation revision: 279 files, 3,600 tests, 3,599 passed and 1 failed, in 273 s. The one failure is the known trunk baseline below. The full suite was not run again on this head. The presentation revision is covered by its affected suites (see Build and environment); the later ULT-1152 commits change only capture fixtures, plans, the capture harness test and its README, and add `test/dev/captureSipaTerms.test.ts`.

## Known trunk baseline

- **`rollupStorageScope.test.ts`** fails on pristine trunk c62bed0205 with five direct `localStorage` accesses (`clearSiteData.ts:18,31,31,161`, `ResetScreen.tsx:33`), from the interaction of #1940 and #1971. The full suite above shows exactly these five.

## SDK test typecheck

`cd packages/sdk && pnpm typecheck:test` reported 284 errors at af2d741390, which is ULT-1152 on 00cde688f, a tree with ULT-1145, ULT-1146 and ULT-1149 applied. None is located in the three SDK test files this layer adds or changes. It was not measured on trunk or on this head, and ULT-1150 has since added SDK test files, so it is not a trunk baseline.

At 0b71c1187c, on next 344a976cf2, the command fails: exit 2 with 285 diagnostics in 67 files, and none in the three SDK test files this layer adds or changes. rev-1152 ran the same command on pristine next 344a976cf2, in a private scratch checkout with the same build closure. It failed with the same 285 diagnostics, identical apart from line positions. No diagnostic comes from the stack. The comparison is `rebase-next-20260928/1152-evidence/sdk-baseline-comparison.md`.

## Unresolved capture-tooling failures

`pnpm test:ui-capture` was not run in full on this head. These tests load no limits plan. Five of its tests failed in the complete run at ffe7021f75 (older trunk 4e4a2fdd0 plus ULT-1152 capture-plan commits) and in the ULT-1149 run on trunk c62bed0205 with ULT-1147. Each cause was identified from source. The source on each cited path is unchanged from c62bed0205 to this head. The layers do change `SettingsScreen.tsx` (two new rows), `errorModal.ts` (a sponsorship-only branch that the claim path does not reach), `sponsoredPaylink.ts` and `NewLinkScreen.tsx`, but not on those paths. By source, no limits layer introduces these failures. These tests were not run on this head or on current trunk alone, so they are not an established trunk baseline.

| Test | Cause |
| --- | --- |
| `feedback.test.mjs:55` | Settings renders two `.ww-settings__banner` buttons (since #1902) |
| `dialog.test.mjs:296` claim signing | a failure before the hand-off shows the "Claim failed" sheet over the prompt (#1944), and the test clicks Accept |
| `dialog.test.mjs:381` prepared creator link | the fixture builds the settled link as `{ ...link, txHash }`, which keeps the prepared URL |
| `dialog.test.mjs:423` phone paylink details | `.ww-txd__info` was removed from the app (#1874) |
| `scanner-app.test.mjs:104` | the connect confirmation offers "Decline", not "Dismiss" (#1629) |

## Registration capture harness

Since #1595 onboarding stays open on Escape and only its Close control dismisses it. [`registration.test.mjs`](../packages/web-wallet/scripts/ui-capture/test/registration.test.mjs) still expected Escape to dismiss the light-scheme dismissible cases. Its complete run at ffe7021f75 therefore failed 8 of 32 cases, each waiting 20 s. On 2c8b9983b4 the run exceeded its 300 s budget after 31 of 32 cases and wrote no report.

This layer corrects the test: Escape must leave the sheet and the native frame open, and then Close dismisses it. The budget and every other check are unchanged.

```shell
cd packages/web-wallet
UI_CAPTURE_TEST_PORT=4681 PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright \
  node --test --test-concurrency=1 scripts/ui-capture/test/registration.test.mjs
```

Result at 3aff0631c7, before the ULT-1151 presentation revision, with no capture job running: passed in 240 s. The report has `ok: true`, 32/32 cases, source 3aff0631c7 with a clean tree, source hashes equal to the committed blobs and no guard errors. All 16 dismissible cases recorded "Close (Escape stays open)". The revision changes `RegistrationSheet.tsx` and `shell.css`, which this test hashes, so this result covers the earlier UI only. On this head the registration sheet is covered by `limits-registration-origin` and `registration-earned-blocked` above and by the ULT-1151 registration tests.

At 0b71c1187c the first run failed one case of 32. `390x844-dark-free`, the first case, timed out after 20 s waiting for the registration sheet. The first page load came 46 s after start, while Vite rebuilt its dependency cache after `build:web-deps`. The second run, with no change, passed 32/32 with `ok: true`, source 0b71c1187c and no guard errors. Both reports are kept in `rebase-next-20260928/1152-evidence/`.

## Evidence limits

- A capture proves no protocol behavior.
- In demo mode the rollup partition is cleared on every load. The unresolved desktop hold is therefore captured across an in-app remount only; reload persistence is covered by `depositSendUnresolved.test.tsx` ("keeps waiting after a reload").
- In the desktop captures, the fixture chooses the next address and writes the late transfer to the store directly. The production behavior is covered by `depositSendUnresolved.test.tsx` ("resumes with a fresh address only when the user starts a new deposit") and the discovery tests.
- `originCapacity` changes only reads for the original portal's key. In captures the processing observer and the registration funding panel read a recorded SIPA's terms from one fixture source. [`captureSipaTerms.test.ts`](../packages/web-wallet/test/dev/captureSipaTerms.test.ts) covers only that the panel's read routes to it while a flow fixture is active and falls back to the real read otherwise. It does not exercise the Vite redirect or the observer; `limits-registration-origin` steps 7–10 are the end-to-end check. In production both surfaces read the portal with `readSipaPortalTerms` for the same implementation.
- The positive-rate race has not run under the parallel CI sandbox configuration. Its margin is 40 DAI, about 6 L2 blocks. If the margin were exceeded, the test fails; it cannot pass falsely.
- The capture clock is frozen. After a Check again, `capacityFixture=clears` reads capacity one second later, so a cleared read is newer than the blocker it replaces, as real time would make it.
- Started recoveries are covered by `depositExitSheet.test.tsx`, and registration-backed deposits held the same way by `depositExitOffer.test.ts`, not by captures.
- The existing ClaimFPC reads have unit evidence only: the tests mock the three utilities, and no sandbox run exercised them. The captures use the fixture's fixed values: an allowance of 100 and a 24-hour renewal period.
- Healthy capacity is quiet: the amount form shows no capacity line, and the capacity details open from the limit line's info button. Tab-order reachability of the info buttons is not captured.
- The earned-registration captures use the seeded registration's signed fee of 4.25 DAI, the same value as its saved terms. The credit is 5 − 4.25 − 0.1 = 0.65 DAI.

## External gates

- **Oxide PR 947** adds the refill helper. It is a draft awaiting the decision to land it. Until it lands and the pin is updated, refill estimates are unsupported. The operation cap is each portal's `TX_AMOUNT_CAP()` getter, read live.
- **Live values.** No live deployment value was read. The sandbox portals use small test buckets. The 50,000 bucket and the refill figures in examples are source defaults only.

## Run records

Raw logs, reports and screenshots are kept in the ULT-1144 orchestration run directory. They are supplementary; the commands and results above do not depend on them.

- SDK sandbox runs: `tasks/ULT-1152/evidence/sandbox-depositCapacity-af2d74139-run3.log` (7/7) and `tasks/ULT-1150/evidence/sandbox-allowanceSummary.log` (4/4).
- SDK test typecheck: `tasks/ULT-1152/evidence/sdk-typecheck-test-r1fix.log`.
- Captures on this head: `/tmp/ult-1144-ui-refresh-20260926/evidence/runs-084742c59/RUNS.txt`, `runs-084742c59-r2/RUNS.txt` (the repeated local runs) and `diagnostic-e275f671c/RUNS.txt`, with each run's `report.json` and plan sha256; `identity.json` and `media-index.json` beside them.
- Screenshot gallery plans: the current files are in [`packages/web-wallet/scripts/ui-capture/plans/limits-gallery/`](../packages/web-wallet/scripts/ui-capture/plans/limits-gallery/); the plans the gallery runs used are the files at f8a9ea3f4b2a20bb5bab169720f551b49c28165c.
- Final integrated validation: `rebase-next-20260928/1152-evidence/` (logs stamped with HEAD and tree state) and `rebase-next-20260928/1152-captures/receipt.json` in the run directory.
- Runs on the no-Noir base: `no-noir-sponsorship-20260928/captures/RUNS.txt` (sponsorship, retry, registration and the superseded first `limits` runs) and `captures-r2/RUNS.txt` (the current `limits` runs), `mapping.json`, `verification.json`, `inspection.json` and `review-inspection.json` in the run directory; checks in `no-noir-sponsorship-20260928/1152-evidence/`.
- Runs on the round-two base: `greptile-20260928-round2/1152-final-evidence/capture-manifest.json` in the run directory.
- Runs after the review corrections: `greptile-20260926/captures/capture-manifest.json` in the run directory, with receipts, plan hashes and the mapping from each earlier gallery image.
- Captures before the presentation revision: `tasks/ULT-1152/evidence/final-06547f087/RUNS.txt` and `final-3aff0631c/RUNS.txt`.
- Registration harness: `tasks/ULT-1152/evidence/registration-harness-3aff0631c/{run.log,report.json}`.
- Full suite, typecheck and fixture tests: `tasks/ULT-1152/evidence/web-full-suite-2c8b9983b.log`, `web-typecheck-3aff0631c.log`, `web-fixture-tests-3aff0631c.log`; on this head `/tmp/ult-1144-ui-refresh-20260926/evidence/web-typecheck-084742c59.log` and `web-fixture-tests-084742c59.log`.
- ULT-1151 presentation revision: `ui-simplification-20260926/1151-handoff.md` in the run directory.
- Unknown capacity on connected deposits: `/tmp/deposit-capacity-policy-20260929/`. The build logs are `build-contracts-3e0195e32.log` and `build-web-deps-3e0195e32.log`. The typecheck, graph, focused, front-core and full-suite logs end in `-d50ccd08e.log`, the focused and typecheck logs at 1772f79a8d end in `-1772f79a8.log`, and each log starts with its source SHA. The proofs against earlier source are `base-regression-proof.txt`, `r1-fix-regression-proof.txt` and `r2-fix-regression-proof.txt`, and `campaignClaimNotice-base.txt` shows the baseline failure. The capture receipts are in `captures-d50ccd08e/`. The logs at 1a4ea7041d end in `-1a4ea7041.log`, among them `build-web-deps-1a4ea7041.log` and `front-core-capacity-1a4ea7041.log`, and `greptile-p1-regression-proof.txt` is the proof against 6f6e482cb.
