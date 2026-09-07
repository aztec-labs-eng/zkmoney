# Swap escrow recovery — implementation plan

Oxide PR [#661](https://github.com/aztec-labs-eng/oxide/pull/661) (merged to oxide `main` as `cfa1f799c161535cd7643eed77a15673a4490671`, the current pin) commits a `recoveryAddress` into `SwapEscrow.Args`, adds `recoverERC20` / `recoverETH` signed like `SIPABase` plus a signature deadline, and splits the factory into `deployAndExecute` (deploy and run the swap) and a deploy-only `deploy`, so a clone whose swap can never succeed still gets code. The plan below was written against the PR branch, where those were `deploy` and `deployEscrow` and the digest had no deadline; the as-built table records the merged names. This plan wires the wallet to that: choose the recovery key at withdraw time, notice when an escrow is not being relayed, and offer the same exit sheet the SIPA deposit flow already has.

The two facts that shape it:

- The wallet has no signal from the oxide-hosted relayer. It marks an L1 operation `dropped` after `maxRetries` (default 10) failed simulations at 30 s backoff and nothing is queryable. "Not relayed" must be read off L1 state, exactly as `syncSipaDeposits` does for SIPAs.
- The vendored pin (`8dc70004`, oxide `main`) has none of the new surface. Vendoring the PR branch is step 0.

Every step names its tests. Steps 1–4 are pure TS and can proceed in parallel branches once step 0 lands; 5–7 depend on 3 and 4.

## Status (as built on `feat/swap-withdraw-fees`)

| Step | Commit | Delta from the plan below |
| -- | -- | -- |
| 0 repin + port | `chore(oxide): repin to oxide #661 and adapt the swap-on-withdraw port` | The escrow prices its ETH floor from the sandbox's `$3,000` `MockV3Aggregator` (`priceFeed`), not the `$1` stub etched for the relayer, so the mock router's `1/3000` ETH rate clears the 200 bps floor as is. The ETH quote is now `0.99 × 1/3000` per DAI because the 3pool hop comes first. |
| 1 sdk | same commit | `buildSwapEscrowRecoverCall` rides the deploy-only `deploy` and `recoverERC20` (with its deadline) through one Multicall3 `aggregate3` when the clone has no code (the same shape as `buildSipaSweepCall`), so recovery is one signature and one tx. The upstream factory helper below is therefore optional. |
| 2 key + record | `feat(withdraw): recovery key, escrow watch, and exits for swap-on-withdraw` | `swapEscrowTarget(record)` rebuilds `{ factory, escrow, args }`; the quote path never predicts an address, so no placeholder was needed. |
| 3 tracker | same commit | As planned. A `recoverable` record whose `deployAndExecute` fills again returns to `swapping`. |
| 4 orchestrators | same commit | No `deploying` stage. The escrow's digest commits a deadline (one hour from signing), so it has its own builder, `buildSwapEscrowRecoverErc20Digest`, beside the SIPA one. |
| 5 web | `feat(web-wallet): swap escrow exits in the withdrawal row and detail` | A sibling `SwapExitModal` rather than a third action on `WithdrawalExitModal`. The recovery destination is a text field in both modes, prefilled with the recipient. |
| 6 mobile | same commit | Mobile plans no swap withdrawals, so only its phase projections changed; no exits were added. |
| 7 docs + e2e | same commit | The swap e2e keeps the operator script for the "nobody ran it" branch (the Playwright browser has no injected L1 wallet), reads `swapping` as the release, and asserts `done` whoever ran the swap. Not done: the second (unswappable → recover) spec, and the runbook §6 sandbox walk, which needs a running sandbox. |

Still open: the second e2e spec; a sandbox walk of both exits.

## 0. Vendor oxide from the PR branch

1. Move the submodule: `git -C vendor/oxide fetch origin jan/ox-1509-swapescrow-zero-amountoutminimum-lets-anyone-sandwich-a-swap && git -C vendor/oxide checkout c552f1aabd55cc8c19224dbfec2e6a26cbc740bf`, then commit the gitlink. The branch is 15 commits ahead of the current pin and not behind it, so nothing else moves.
2. The pin gate (`.github/scripts/assert-oxide-pin-on-main.sh`, `ci-oxide-pin.yml`) rejects a pin that is not an ancestor of oxide `main`. Add the `pin-pre-merge` label to the wallet PR; drop it and repin to the merge SHA once #661 lands. The PR stays a draft until then.
3. Rebuild the vendored packages: `pnpm sandbox:up` handles the SHA-stamped rebuild; force a full pass per `docs/sandbox-e2e-runbook.md` §"The vendored oxide packages" if a previous build was interrupted. `gen_abis.mjs` now also emits `MockCurve3Pool`; confirm `@oxide/l1-contracts` exports `MockCurve3PoolAbi` / `MockCurve3PoolBytecode` and that `SwapEscrowFactoryAbi` carries `deployEscrow`.
4. Fix the compile breaks the repin causes (all in code the wallet ported, so they surface as tsc errors, not silent drift):
   - `packages/sdk/src/oxide/swapOnWithdraw.ts` — `SwapEscrowArgs` gains `recoveryAddress`; `encodeSwapEscrowArgs` is five words. See step 1.
   - `packages/backend/scripts/deploySandboxOxide.ts` `deploySwapOnWithdrawStack` — the factory constructor takes `threePool` and `ethUsdFeed`. Deploy `MockCurve3Pool`, `setCoins(dai, usdc, usdt)`, `setRate` for USDC and USDT at parity, mint liquidity to the pool instead of the router for the stable routes (the router now serves only the ETH leg). Pass the etched feed address (`etchRelayerPriceFeed`) as `ethUsdFeed`; the ETH route's min-out is priced from it, so `SWAP_ETH_RATE` on the mock router must clear `ETH_MAX_SLIPPAGE_BPS` against that feed's answer or the sandbox ETH route reverts. Mirror `yarn-project/end-to-end/src/e2e_swap_on_withdraw.test.ts` in the PR.
   - `packages/backend/scripts/executeSandboxSwapEscrow.ts` — takes a fifth argument, `swapRecoveryAddress`, until step 5 makes it redundant.
5. Verify: `pnpm build` from `packages/backend`, `pnpm --filter @obsidion/sdk test` (`test/oxide/swapOnWithdraw.test.ts` cross-checks encodings against the ABI and must be updated for the fifth arg), `pnpm sandbox:up`, then the runbook's swap-on-withdraw walk in §6 end to end. The sandbox relayer runs at the vendor pin, so after the repin it executes escrows with min-outs itself (`d072db826` already etched the $1 feed it prices with).

Land this as its own PR: `chore(oxide): repin to oxide #661 and adapt the swap-on-withdraw port`.

## 1. SDK: escrow args and encoders (`packages/sdk/src/oxide/swapOnWithdraw.ts`)

`planSwapOnWithdraw` takes `recoveryAddress: Address` (required, non-zero, like the upstream builder) and a required `nonce` — the caller derives the key from the nonce, so the plan can no longer draw the nonce itself. Add, beside `encodeSwapEscrowDeploy`:

- `encodeSwapEscrowDeployEscrow(args): Hex` — `factory.deployEscrow(args)`.
- `encodeSwapEscrowRecoverErc20Call({ escrow, signature, target, token, nonce }): { to, data }` — shaped like `encodeRecoverErc20Call` in `services/sipaClaim.ts`.
- `swapEscrowArgsFromRecord(record)` lives in front-core (step 2), not here; sdk stays record-blind.

Tests: extend `packages/sdk/test/oxide/swapOnWithdraw.test.ts` — five-word encoding matches `SwapEscrowFactoryAbi`'s `deploy` input, zero recovery address throws, the two new encoders decode back through the ABI.

## 2. Recovery key and record fields

**Key.** SIPA's recovery key is `stealthScalar + messageSecret`, unlinkable only because the note secret is private. The swap nonce is public (it rides the DA broadcast inside the escrow args), so an additive tweak would let anyone subtract `H(nonce)·G` and link every escrow to one stealth key. Derive with the master secret as the hidden input instead:

```
deriveSwapEscrowRecoveryKey(masterSecret, swapNonce): { scalar, address }
  scalar = deriveScalar(masterSecret, "oxide:swap-escrow-recovery" ‖ swapNonce)
```

in `packages/front-core/src/oxide/oxideAccountKeys.ts` beside `deriveStealthKey`. Same secp256k1 path, same `K1Point → EthAddress` helper as `deriveRecoveryAddress`.

**Record** (`packages/front-core/src/core/services/bridge/types.ts`):

| field | purpose |
| -- | -- |
| `swapRecoveryAddress?: Address` | the committed signer identity; the re-derive guard compares against it |
| `swapEscrowFactory?: Address` | the factory the CREATE2 address was derived from; a repin moves the factory and recovery must encode against the old one |
| `swapExecuteTxHash?: Hash` | the `SwapEscrowExecuted` tx |
| `recoveryTxHash?: Hash` | mirrors `SIPADepositRecord.recoveryTxHash` |
| `recoveryTarget?: Address` | where the DAI went |

`swapEscrowArgsFromRecord(record): SwapEscrowArgs | undefined` in `withdrawalRecipients.ts`'s neighbourhood, undefined when any of `swapOutput`, `swapNonce`, `swapRelayerTip`, `swapRecoveryAddress` is missing — a pre-repin record can never be recovered and every offer below returns null for it, the way `recoveryReasonFor` returns null without `messageSecret`.

**Phases** (`packages/core/src/types/index.ts` `WithdrawalPhase`): add `swapping`, `recoverable`, `recovered`. `done` on a swap record now means the executed log exists. Update `POST_MINE_NONTERMINAL_PHASES`, `SETTLED`-style sets, `isWithdrawalDelayed`, and every exhaustive switch (`WITHDRAWAL_PHASE_LABEL`, `PHASE_STATUS`, `txDetail.ts` on mobile, `activityView.ts`, `paymentsChat.ts`).

**Gateway** (`packages/web-wallet/src/features/withdraw/withdrawGateway.ts` `submitSponsoredWithdrawalFlow`): generate `nonce = Fr.random()`, derive the key from `getAuthService().getSecretKey()` (the `webStealthKey` path in `features/deposit/sipaRecovery.ts` shows the plumbing), pass both to `planSwapOnWithdraw`, and write `swapRecoveryAddress` + `swapEscrowFactory` into `store.create` before the burn signs — the same "written before the burn" contract `swapNonce` already carries. Both quote paths (`withdrawQuote.tsx`) need a placeholder recovery address for the address-only prediction, or the quote helper stops predicting the address.

Tests: `oxideAccountKeys.test.ts` (deterministic, differs per nonce, differs per master secret, matches a fixed vector), `withdrawGateway.test.ts` (record carries both fields, plan received the derived address), `WithdrawalStorage` round-trip with the new fields.

## 3. Tracking: a swap leg in `WithdrawalTrackingService` (front-core)

Inject `SwapEscrowReader` beside `WithdrawalFinalizationReader`:

```
interface SwapEscrowReader {
  daiBalance(escrow): Promise<bigint>
  executedTxHash(factory, escrow): Promise<Hash | undefined>   // SwapEscrowExecuted(escrow) log, from the burn's L1 block
  deploySimulates(factory, args): Promise<boolean>              // eth_call factory.deploy(args); false on revert
}
```

Web and mobile supply a viem-backed implementation in their platform layer, like today's finalization reader. Node RPC only, so the reader interface and the phase logic stay in front-core.

Tick logic:

| state | transition |
| -- | -- |
| `finalizing_l1`, `isSpent` true, swap record | `swapping` (direct records still go `done`) |
| `swapping`, executed log present | `done`, stamp `swapExecuteTxHash` |
| `swapping`, balance > 0, `deploySimulates` false | `recoverable` |
| `swapping`, balance > 0, simulation ok | stay; the web `isStuckSwap` clock drives the CTA |
| `recoverable`, balance 0, no executed log | `recovered` (self-healing, mirrors `syncSipaDeposits` :501-515) |
| `recoverable`, executed log present | `done` (someone ran the swap after all) |

Keep the delayed-threshold logic: `isWithdrawalDelayed` applies to `swapping` too. `canSelfFinalizeWithdrawal` is unchanged; add `canSelfExecuteSwap(record)` = `swapping` and args present, and `canRecoverSwap(record)` = `recoverable` and args present.

Tests: `WithdrawalTrackingService.test.ts` gains one case per row above, plus "reader throws → tick deferred, phase untouched".

## 4. Front-core orchestrators (`packages/front-core/src/oxide/swapEscrowRecovery.ts`)

`runSwapEscrowRecovery(deps)` shaped like `runSipaRecovery`:

1. Rebuild args from the record; throw a user-facing error when they are missing.
2. Re-derive the key from `masterSecret` + `swapNonce`; throw on mismatch with `swapRecoveryAddress` (fail closed, same wording as SIPA's guard).
3. Pre-submit balance read; throw "this swap has already completed" on zero — `recoverERC20` over an emptied escrow reverts on `EmptyBalance`, but the check keeps the store honest before a wallet prompt.
4. Random 32-byte nonce, `buildRecoverErc20Digest({ contract: escrow, chainId, target, token: dai, nonce })` and `signSipaRecovery` — the digest is byte-identical to SIPA's, so both helpers are reused; the `sipa` parameter was renamed `contract`.
5. `buildSwapEscrowRecoverCall({ deployed, ... })`: a direct `recoverERC20` on a clone with code, else Multicall3 `aggregate3` over `factory.deployEscrow(args)` and `recoverERC20`, all-or-nothing. One transaction either way.
6. Send, wait, `store.patch(l2TxHash, { phase: "recovered", recoveryTxHash, recoveryTarget })`.

`runSwapEscrowExecute(deps)` is the self-execute path: `factory.deploy(args)` from the user's EOA, tip paid to that EOA; on receipt patch `swapExecuteTxHash` and `phase: "done"`. Only DAI is ever stranded (every route reverts atomically), so `recoverETH` stays out of the wallet as it does for SIPA.

Both take the existing `L1ExitChannel` (`target`, `sendTransaction`, `waitForReceipt`); move that type from `features/deposit/sipaRecovery.ts` into front-core so both features import it.

Tests: `swapEscrowRecovery.test.ts` — mismatch guard, missing args, zero balance, deploy-then-recover ordering when the escrow has no code, skip deploy when it has code, store patch on success, no patch on receipt failure.

## 5. Web UI

Mirror the deposit exit flow file for file:

- `features/withdraw/swapRecovery.ts` — `STUCK_SWAP_MS` (5 min, the relayer's drop budget), `SwapExitReason = "unswappable" | "stuck"`, `isStuckSwap`, `swapExitReasonFor(record, now)`; `recoverSwapWithdrawal(record, opts)` and `executeSwapWithdrawal(record, opts)` wiring `injectedWalletChannel` / `desktopBridgeChannel` (moved beside `L1ExitChannel`) to the step-4 orchestrators. Default the recovery target to `record.recipient` (the address the user already chose to be paid at) with the desktop channel's typed override.
- `ui/screens/useActivityEntries.tsx` — `withdrawalExitOffer(record)` beside `depositExitOffer`: `{ reason, canExecute, title }` with "Run swap manually" while stuck and "Recover" once unswappable; `WithdrawalRow` badge "Needs recovery", reuse `STUCK_SUBLINE`; the detail offer stays available before the stuck clock elapses, as for deposits.
- `features/withdraw/WithdrawalExitModal.tsx` — action union `"finalize" | "execute" | "recover"` (the counterpart of `DepositExitModal`'s `"sweep" | "recover"`), same `form / working / done` phases, `L1ExitStage` gains `deploying` with the label "Preparing the escrow"; titles "Swap taking too long" / "Recover withdrawal" / "Withdrawal recovered"; button "Recover DAI to `<recipient>`"; analytics `withdrawal_swap_executed`, `withdrawal_swap_recovered`, error scope `withdrawal:recovery`, `useScreenedAddress(target, "withdrawal-exit")`.
- `features/withdraw/unswappableCopy.ts` — two causes: output below the slippage floor (the DAI stays until the pool price returns or you recover it), recipient contract rejects ETH; degrade to "Recovering the funds needs details this wallet hasn't stored." when args are missing.
- `ui/screens/WithdrawalDetailModal.tsx` — `PHASE_STATUS` for `swapping` ("Waiting for the swap"), `recoverable` ("Needs recovery", failed badge), `recovered` ("Recovered", cancelled badge); rows for `swapExecuteTxHash` and `recoveryTxHash`; the unswappable note; the exit button through the shared sheet. `waitingNote.ts` gains a `swapping` note.
- `withdrawalStatus`, `activityView.ts` (`neverCreditsL2`-style classification, "Needs recovery" badge).

Tests: `swapRecovery.test.ts`, `withdrawalExitSheet.test.tsx` (three actions, stage labels, done copy), `withdrawalWaitingNote.test.ts`, `activityView.test.ts`, `useActivityEntries` row/offer cases, `detailHeroBadge.test.tsx` for the new phases.

## 6. Mobile

`useWithdrawalFlow` (or the hook that owns withdrawal tracking) gets `recoverSwapWithdrawal(record)` and `executeSwapWithdrawal(record)` calling the front-core orchestrators with the WalletConnect address as channel, exactly as `useSIPADepositFlow.recoverDeposit` does. Prompt via the same `Alert` shape as the SIPA one in `app/(tabs)/index.tsx`: "Swap needs recovery" / "This withdrawal's swap can't complete. Send the DAI to your connected wallet instead?" / "Recover". `platform/bridge/txDetail.ts` status strings for the three phases; the key derivation reads the master secret through `MobileMasterKeyProvider`. Tests: `txDetail.test.ts`, `activityTransforms.test.ts`.

## 7. Notifications, docs, e2e

- `BridgeNotificationProducer` — "Swap needs recovery" on `recoverable`, "Withdrawal recovered" on `recovered`; `paymentsChat.ts` thread lines to match. Tests in their existing files.
- `docs/bridge/withdrawals.md` — add a swap-on-withdraw section: escrow, relayer, min-outs, the three phases, self-execute, recovery (the `sipa-deposits.md` §"Sweep economics and recovery" paragraph is the template). Update the phase table. `docs/sandbox-e2e-runbook.md` §6: the manual-fallback script is superseded by "Run swap manually"; keep the `cast logs` verification.
- `packages/web-wallet/e2e/bridge/withdraw-swap.spec.ts` — replace the shell-out to `executeSandboxSwapEscrow.ts` with the "Run swap manually" CTA, which removes the CI skip. Add a second spec that sets the mock 3pool rate below parity so `deploy` reverts, asserts the row reaches "Needs recovery", recovers to the recipient, and checks the DAI landed.
- Delete `executeSandboxSwapEscrow.ts` once the e2e no longer needs it.

## Upstream follow-up (optional)

The wallet already collapses recovery to one transaction through Multicall3. A factory entry point

```
SwapEscrowFactory.recoverERC20(SwapEscrow.Args calldata args, bytes signature, address target, address token, bytes32 nonce)
```

that runs `_cloneIfAbsent` and forwards to the escrow would do the same without Multicall3; the escrow's `recoverERC20` has no caller restriction, so this is a pure convenience seam. Also: the PR body still says the recovery address was dropped while the diff carries it — fix the body before review.

## Risks and open points

- **Quote path.** `withdrawQuote.tsx` predicts the escrow address for display only; with `recoveryAddress` in the args it needs either the real derived address (a passkey prompt at quote time) or a documented placeholder. Prefer the placeholder and derive only at submit.
- **Sandbox ETH route.** The min-out is priced from the etched feed; the mock router's ETH rate has to clear it or every sandbox ETH-route withdrawal turns `recoverable`. That is also the cheapest way to exercise the recovery e2e.
- **Pre-repin records.** Escrows committed without a recovery address are unrecoverable by construction; the UI must show the "details not stored" note rather than a dead button.
- **Linkability.** The recovery address is public in the broadcast; the derivation in step 2 is what keeps escrows of one wallet unlinkable. Do not replace it with the SIPA additive form.

## Test gates per PR

| PR | gate |
| -- | -- |
| 0 repin | `pnpm build` (backend), sdk tests, `pnpm sandbox:up`, runbook §6 walk |
| 1–4 core/sdk/front-core | package tests, `pnpm build` from `packages/front-core` |
| 5 web | `pnpm test` in web-wallet, `withdraw-swap.spec.ts` both cases on the sandbox |
| 6 mobile | wallet-mobile unit tests, manual walk on device against the sandbox |
| 7 docs/e2e | CI with the e2e skip removed |
