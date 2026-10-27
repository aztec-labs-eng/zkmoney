---
title: Withdrawals
---

# Withdrawals

Withdrawals use the live L2→L1 flow. The user authorizes a private L2 burn that settles into the deployment's `PlainWithdrawalExecutor`, and the same L2 transaction broadcasts the withdrawal's finalization request to relayers. Once the burn's checkpoint is proven, a relayer calls `OxidePortal.withdraw`; the Portal keeps the prover tip and hands the rest to the executor, which pays the relayer tip and forwards the rest to the recipient. The wallet does not run a production relayer. Oxide's hosted relayer normally releases withdrawals, the owner can submit the same call from chain data alone, and the wallet watches chain state.

The behavior below was verified against
[`TokenService.exitToL1Private`](../../packages/sdk/src/services/TokenService.ts),
[`planWithdrawal`](../../packages/sdk/src/services/plainWithdrawal.ts),
[`buildTeeOperation`](../../packages/sdk/src/services/teeOperation.ts),
[`WithdrawalTrackingService`](../../packages/front-core/src/core/services/bridge/WithdrawalTrackingService.ts),
the persisted [withdrawal types](../../packages/front-core/src/core/services/bridge/types.ts),
the sdk's
[`L1WithdrawalFinalizationReader`](../../packages/sdk/src/oxide/withdrawalFinalization.ts),
[`recoverBurnWithdrawals`](../../packages/sdk/src/oxide/burnWithdrawals.ts), and
[`buildWithdrawFinalizationCall`](../../packages/sdk/src/oxide/withdrawFinalizationCall.ts).


## End-to-end flow

```text
authorize + submit one private L2 tx: token withdraw + finalization request broadcast (+ escrow run broadcast)
  → burn mined; DA attests the withdrawal message; owner receives its recovery events; Broadcaster logs the request
  → relayer reads the request, checks the burn tx sent its message, and waits for its MessageInOutbox condition
  → checkpoint proven; L2→L1 Outbox message becomes consumable
  → relayer builds OxidePortal.withdraw from the request, the Outbox witness and a fresh enclave signature, and submits it
  → Portal checks payload hash, cap, checkpoint, enclave co-signature, Outbox membership, and spent state
  → Portal keeps the prover tip and hands the rest to PlainWithdrawalExecutor
  → executor takes its fee, pays the relayer tip to the relayer's tipRecipient and the rest to the recipient
  → wallet observes $isWithdrawalSpent(withdrawalId) and marks done
```

## The burn

`TokenService.exitToL1Private` builds the token's `withdraw(from, executor, user_payload_hash, amount, prover_tip, authwit_nonce)` inside the TEE operation pipeline; `planWithdrawal` supplies its arguments. The executor is the manifest's `plainWithdrawalExecutor`. The user payload is `(recipient, relayerTip)` with `relayerTip = WITHDRAW_RELAYER_TIP` (0.1 DAI, a flat amount agreed with oxide, declared in `@obsidion/core/constants`), and the token commits only to its `sha256_to_field` hash. `exitToL1Private` and `exitToL1PrivateSponsored` take an optional `proverTip` (default `0`) and burn it as `prover_tip`; the web wallet takes it from the withdrawal quote's fee and stores it on the record (absent when zero), and a swap-on-withdraw plans its escrow net of the same tip. The golden-ticket registration burn carries the tip its review commits: the offered tip when it is worth it and the link still covers the burn, else 0 (see [Golden ticket](../paylink/golden-ticket.md#3-the-burn)). The portal pays the tip through `claimProverTips` to the first prover to post a proof covering the burn's checkpoint, whether or not that proof comes early. What a tip buys is speed: oxide provers post a partial-epoch proof that covers the burn early when the tips they would collect pay for it. The sponsored exit needs no FPC change: the user's `authorize_intents` intent hashes the whole `withdraw` call, tip included. A paylink claimed to L1 (`claim_to_l1`, see [Paylink Contracts](../paylink/paylink-contracts.md#5b-claim-to-l1)) and a vouchered link's exit (`exitPaylinkWithVoucher`) are planned the same way.

At release the Portal keeps the prover tip and hands the rest to the executor, which takes its `FEE()` for its `BENEFICIARY` (see [Executor fee and beneficiary](#executor-fee-and-beneficiary)) and pays the relayer tip out of what is left. The recipient receives `amount - proverTip - fee - relayerTip`. A relayer tip above what is left after the fee makes the release revert, so `buildTeeOperation` checks every plain withdrawal with oxide-lib's `assertPlainWithdrawalTip` before the burn (sdk `assertWalletWithdrawals`). `planPayout` reads the fee through the `l1` client its options carry; an escrow withdrawal passes the fee its escrow was priced with, since a Sky withdrawal executor has none. Every withdrawal record carries `relayerTip`, the executor its burn pays (`deployment.executor`) and, for an executor that charges one, `withdrawalFee`, so a row can name what the recipient lands.

The burn transaction also broadcasts, through the manifest's `l2Broadcaster`, the withdrawal's finalization request: an L1 operation targeting the Portal under the `MessageInOutbox` condition, whose calldata is the encoded finalization data (executor, amount, prover tip, randomness, the enclave's withdrawal signature from the burn, and the user payload) rather than a portal call. `planPayout` names where it goes (`FinalizationRequestBroadcastParams`: `broadcaster`, `portal`, `payoutToken`), `buildTeeOperation` appends one request per withdrawal after the batch's other unsigned calls once the enclave has signed, and it refuses a batch whose withdrawal broadcasts none. Oxide's relayer verifies each request against the transaction that broadcast it and drops one whose message that transaction did not send, so the request must ride the burn's own transaction. The Broadcaster's public function never emits its arguments: relayers read the request from the node's tx object, which the node serves only until the transaction is finalized, and it never reaches blobs.

The burn's DA carries no withdrawal values: it attests only the withdrawal's message hash (`publish_da`), and the token's `withdraw` delivers the withdrawal's recovery data to `from` as encrypted `WithdrawalRecoveryChunk` events, one per chunk. The chunks reach the token in capsules, not in call arguments (the batch adds them with oxide-client's `buildRecoveryChunkCapsules`, in both passes): they hold the enclave's withdrawal signature, which exists only after the enclave signs, while the user's authwit or sponsored intent over the `withdraw` call is signed before it. The recovery data is the full finalization data the request carries, plus the wallet's memo, so the owner can finalize from chain data alone after the request's tx object is gone. A memo can take a second chunk, which ClaimFPC's gas model budgets. The sdk's `recoverBurnWithdrawals` reads it back through oxide-client's `recoverWithdrawals`, which verifies each withdrawal against the burn tx; the token must be registered with its immutables and the PXE synced past the burn. A withdrawal a contract makes inside its own call (a paylink's `claim_to_l1`) delivers its recovery data to that contract, the escrow, which the wallet does not recover from.

The token is counterfactual: its address commits to its immutables (`portal`, `teeRegistry`, `name`, `symbol`, `decimals`, `maxNoteAmount`), and its private functions read them from the PXE, so every PXE that calls it must store them first (`store_immutables`). The manifest publishes those values in each bridge's `l2TokenImmutables`; the L2 token's name and symbol may differ from the underlying ERC-20.

The wallet resolves everything about a token from its L2 address, token first ([`features/token/oxideToken.ts`](../../packages/web-wallet/src/features/token/oxideToken.ts)). `bridgeOfToken` finds the bridge that lists the address, in the profile's manifest or another generation's, with no profile entry needed. `oxideTokenImmutablesOf` uses that bridge's published immutables and checks its TeeRegistry and amount cap against the Portal on L1, cached per portal. Older manifests without the payload use oxide-client's `readOxideTokenImmutables`, which reads the underlying's metadata. `TokenService` stores the values once per wallet and token before its first token call, from the source the app sets with `TokenService.setImmutablesSource`. Storing them checks the token's address commits to them, so every token call runs against verified values. From them come:

- the Portal and `TeeRegistry` (`portalOfToken`) and the portal domain withdrawal messages hash under (`portalDomainOfToken`);
- the name, symbol and decimals `TokenService.fetchTokenInformation` reports. Every withdrawal record stores its token's `tokenSymbol` and `tokenDecimals`, and its amounts, the activity rows and the CSV export are in those units. Records stored before `tokenDecimals` existed are all of 18-decimal tokens, and the store fills it in on load.

One enclave fleet serves every token of a deployment, reached at the deployment's router URL (the manifest's `enclaveUrl`, or the `VITE_ENCLAVE_URL` override). A request names its portal domain, so the wallet keeps one `FleetSigner` per fleet and domain (front-core `sharedFleetSigners`) and `teeSignerOfToken` hands every flow, Main, Savings and a retired deployment's token alike, the signer of its token's domain.

### Faster withdrawals

On the balance withdrawal's review step the wallet offers a speed choice: Standard (no tip) and Faster (a prover tip), each with its ETA, and Faster with its cost in DAI. The Withdrawal fee and Sending total rows include the chosen tip, Faster is disabled when the balance cannot cover the tip on top or the tip would put the burn over the per-withdrawal limit, and Confirm waits until the fee on screen was priced with the tip the burn will carry. Standard is the default, and Faster falls back to Standard whenever it stops being offered. Claiming a paylink to L1 offers the same row on its review, with the tip in the Network fee and You receive rows, the burn and the record; on an email link's swap route the tip is fixed with the planned leg, so switching between tipped and untipped re-plans it and asks for the email proof again.

The tip buys an early partial-epoch proof, not a guaranteed one: oxide's provers post it when the tips and prover subsidy of the claims it captures cover its L1 cost, and the portal pays the tip either way. The sdk's `quoteWithdrawalProverTip` prices it with oxide-client's `quoteProverTip` (the relayer's own rule, which values DAI at par with USD) from the L1 gas price, the chain's Chainlink ETH/USD feed, `ProverSubsidy.quoteSubsidy(1)` and the burn's one-based checkpoint index in its epoch, since the proof's gas grows with each checkpoint it covers. The relayer decides minutes after the burn, so the wallet quotes at `PROVER_TIP_GAS_PRICE_BUFFER_BPS` of the gas price it reads and rounds up to a whole cent.

Front-core's `WithdrawalSpeedupEstimator` gives both ETAs from node RPC and recent `L2ProofVerified` logs. Without a tip the burn waits for its epoch's full proof, which lands a measured latency after the epoch ends. A partial proof covers the epoch's prefix up to the burn; the prover proves checkpoints as they land, so it follows the burn's checkpoint by a latency that does not grow with the prefix (a few minutes; calibrated from recent partial proofs, 3 minutes until there are enough), but it builds on the previous epoch's proof and cannot land before it. A burn early in an epoch gains the most, since the full proof is furthest away. A partial proof proves the epoch's prefix from its first checkpoint, so a burn late in the epoch is covered by the full proof first and its tip buys nothing: when the landing window reaches past checkpoint `LAST_TIPPED_CHECKPOINT_INDEX` (25), the Speed row is hidden and the burn carries no tip. The tip is fixed before proving starts and proving runs in the browser, so the burn's landing is a window, not a time: the web wallet keeps this device's recent confirm-to-mined durations (`burnTiming.ts`, a wide default before the first burn), and the estimator reports the smallest speedup anywhere in that window. Both ETAs count from the burn's landing: the L2 confirmation ahead of it is the device's proving, not the chain's wait, and a burn's L2 receipt means its checkpoint is already on L1. The wallet re-quotes on the swap quote's cadence while the step is open, since waiting moves the burn later in its epoch. While the first quote is worked out the row reads "Checking…". The Speed row is hidden when the quote or the estimate fails and when the tip is zero (the subsidy already pays for the proof). When the tip would not save `FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS` for certain, the row shows Faster as chosen and closed and the burn carries no tip: it is already as fast as it can be. Otherwise both speeds are listed with their ETAs, and Faster is disabled, with the reason, when the amount would not cover the tip.

Every flow that tips a burn (the balance withdrawal, the fresh-address withdrawal, claiming a paylink to L1 and the golden-ticket registration) takes its choice from `useSpeedChoice`, settles the tip against what it can afford with `useSpeedOutcome`, and shows it with `SpeedRow`. A flow opens on Faster when the latencies were measured from recent proofs (so a prover acts on tips), the tip is at most 2 DAI and at most 10% of the amount; otherwise it opens on Standard. The opening choice is fixed by the first offer, so later quotes never flip it.

The choice is offered on every network. Where no prover acts on tips, a tipped burn finalizes with the full epoch proof like any other.

## Executor fee and beneficiary

Each bridge deploys one withdrawal executor, and the manifest names it as the bridge's `plainWithdrawalExecutor`. The sdk models it as `WithdrawalExecutor` (`oxide/withdrawalExecutor.ts`): its address, its kind, the portal it serves, its `FEE` and its `BENEFICIARY`. All of them are immutables, so the wallet reads them once per session (web wallet `withdrawalFee.ts`), and an executor's fee today is the fee every burn through it paid. The kind is a property of the bridge. A `plain` executor (`PlainWithdrawalExecutor`, through oxide's `FeeChargingExecutorBase`) takes `min(FEE, amount)` in the asset from each withdrawal and sends it to `BENEFICIARY`, and it serves both direct and swap-on-withdraw burns. A `sky` executor (`SkyWithdrawalExecutor`, listed by the deployment's Sky feature beside the sUSDS bridge's own plain executor) redeems sUSDS to DAI; it does not extend `FeeChargingExecutorBase` and has no `FEE` or `BENEFICIARY`, so the model types it as a `FeeFreeExecutor` with `fee: 0n` (see [Savings moves](savings-moves.md#where-the-fee-goes)). A refund through any executor pays no fee. The Portal takes no fee of its own. Fees are fixed amounts in the asset's units.

The beneficiary is the protocol's: the FPCFunder today, or a fee pool that splits the fee. On the sandbox it is a stand-in, anvil account 1 (`OXIDE_SANDBOX_FEE_BENEFICIARY`), and the executor charges 0.1 DAI (`OXIDE_SANDBOX_WITHDRAWAL_FEE`; `0` deploys a fee-free executor). The sdk test harness deploys its executor with the same fee (`HARNESS_WITHDRAWAL_FEE`) to a code-free stand-in (`HARNESS_FEE_BENEFICIARY`).

The withdraw sheets show the fee inside the Withdrawal fee row and say who receives it under the row ("Includes a $0.10 protocol fee paid to 0x70997…c79C8."). The wallet reads an executor through the bridge's manifest entry and refuses one whose `PORTAL` is not the bridge's portal.

A bridge can replace its executor (a new fee, a new beneficiary), and a burn already on its way keeps the executor it named. So every record stores its burn's executor in `deployment.executor` and the fee it took in `withdrawalFee`:

- A new record stamps the executor of the deployment the burn pays (`currentDeployment`).
- A rescan reads the executor off each recovered burn's finalization data, accepts every executor that serves the scanned portal, and stamps each rebuilt record with that executor and its `FEE`, not the fee of the executor the bridge lists today.
- A self-finalize sends the burn to the portal and through the executor its record names; `buildWithdrawFinalizationCall` refuses a burn whose recovered executor differs from it.
- A rescan skips a burn whose executor's terms cannot be read, and finds it again on a later scan.

Records are versioned (`WITHDRAWAL_RECORD_VERSION`). Version 1 records predate the executor stamp. The rescan reads every burn's recovery data anyway, so `rebuildWithdrawals` also migrates: `WithdrawalStorage.migrateExecutors` stamps each version 1 record whose burn it found with the executor that burn paid, and that executor's fee where the record names none, then marks it version 2 and never restamps it. A record whose burn no scan has found stays at version 1. Its self-finalize uses the executor the bridge lists, and it is refused when the record's portal is not the bridge's.

## Withdrawal phase machine

The normal successful order is:

```text
submitting → l2_mined → awaiting_proven → finalizing_l1 → done
```

| Phase | Meaning | Authoritative evidence |
| --- | --- | --- |
| `submitting` | The user confirmed and the client is validating, signing, proving, or submitting the L2 burn. It is keyed by a local id because an L2 hash may not exist yet. | Local operation/proving state. |
| `l2_mined` | The token `withdraw` burn was included on L2; the record has its L2 tx hash, block number, raw amount, and reorg anchor. | Mined L2 receipt. |
| `awaiting_proven` | The burn is mined but its receipt has not yet reached proven/finalized status. | L2 receipt status below proven. |
| `finalizing_l1` | The L2 receipt is proven or finalized and the client is polling the L1 Portal for release. | Proven/finalized L2 receipt. |
| `swapping` | Swap-on-withdraw only. The Portal released the withdrawal, the executor paid the DAI to the withdrawal's swap escrow, and the client is watching the escrow for a relayer's `SwapEscrowFactory.deploy`. | `$isWithdrawalSpent == true` on a record that burned to an escrow; the escrow still holds DAI. |
| `recoverable` | Swap-on-withdraw only. The escrow holds DAI its route cannot deliver: a `deployAndExecute` simulation reverts (the fill would miss the slippage floor, or the ETH recipient rejects ETH). `recoverERC20` is the exit. Returns to `swapping` if a later simulation fills. | Escrow DAI balance above zero and `eth_call factory.deployAndExecute(args)` reverting. |
| `recovered` | Swap-on-withdraw only. The user's `recoverERC20` moved the escrow's DAI to the address they chose. Terminal. | Confirmed recovery receipt, or an emptied deployed escrow with an `EscrowRecovered` log (`SwapEscrowRecovered` from an escrow deployed before oxide's `EscrowBase`, such as the prod v6 factory's). |
| `done` | The L1 payout completed: the Portal reports the withdrawal id spent on a direct withdrawal, or the escrow ran its swap on a swap-on-withdraw. The L1 release transaction hash is attached only when it can be resolved unambiguously. | `OxidePortal.$isWithdrawalSpent(withdrawalId) == true`, plus an emptied deployed escrow (`EscrowExecuted`, or `SwapEscrowExecuted` from an older factory) on a swap. |

The tracker derives the finalization key lazily because the burn's indexed effect can lag its mined
receipt:

```text
withdrawalId = sha256(burnTxHash || messageHash)
```

`messageHash` is the withdrawal message hash the burn's DA attests under the record's L2 token (sdk `fetchWithdrawalIds`), so the tracker derives the id without the withdrawal's private values. The message binds the L1 Portal, the L2 token, the rollup version, the L1 chain id, and the withdrawal content. Failure to find the effect immediately is retryable. Once the id exists, the tracker advances on the L2 receipt, then treats `$isWithdrawalSpent` as the authoritative done signal. The explorer link is optional: it is the transaction of the Portal's `WithdrawalOrRefund` log with `flow = Withdrawal` and `nullifier = withdrawalId`, and failure to find one never blocks `done`.

`failed` is a terminal record state outside the normal success path. It applies to a definitive pre-mine local error or cancellation, and to the explicit reorg case where a previously observed burn reverted, or still reads dropped five minutes after it first did. One dropped answer is not evidence: a node answers dropped for any hash it has not seen. The record keeps the time of the first dropped answer in `burnDroppedAt` and clears it on any other answer, so the five minutes span page loads. A withdrawal already released on L1 is never failed this way. The reorg failure is the one `failed` that can be undone: if the burn's receipt later shows it included and successful, the record returns to `l2_mined` and tracking resumes. A transient RPC error, missing index, unproven checkpoint, unavailable relayer, unfunded subsidy, or gas spike after a canonical burn is not `failed`.

## Delayed does not mean failed

`delayed` is a UI state calculated from the record, not a persisted phase. It applies when a record has spent longer than the configured threshold in `l2_mined`, `awaiting_proven`, `finalizing_l1`, or `swapping`; the stored phase and watcher remain active. “Check again” performs another chain poll. It must never submit a second burn for a canonical post-mine record.

After the burn is canonical, the user's L2 funds are committed to an L1 exit and anyone can finish it. A hosted-relayer outage changes completion time, not validity. Submitting another burn does not help and could create a second attempt against the same spend.

## Relayed release and self-finalization

`OxidePortal.withdraw` is permissionless. Oxide's relayer normally submits it: it picks up the finalization request, waits until the burn's message has an Outbox witness, builds the call from the request (with the Outbox witness and a fresh enclave signature over the proven checkpoint's archive), and fills the relayer payload with its tip recipient and, when configured, the deployment's `WithdrawalSubsidy`. It releases only withdrawals through the deployment's plain withdrawal executor. Relayers simulate and relay only when the payout (relayer tip plus any subsidy) covers their gas, so a withdrawal can sit unreleased while gas is high; it is delayed, not failed.

The web wallet offers a manual release for a proven withdrawal no relayer has released (`selfFinalize` in [`features/withdraw/selfFinalize.ts`](../../packages/web-wallet/src/features/withdraw/selfFinalize.ts)). `buildWithdrawFinalizationCall` assembles it from the burn tx hash and the account that burned: it recovers the owner's finalization data from the burn's recovery events (`recoverBurnWithdrawals`), refuses a withdrawal through any executor but the one its record names, refuses when the id is already spent or the message has no Outbox witness yet, and only then builds the calldata with oxide-client's `buildWithdrawalFinalizationCalldata`, which asks the enclave to sign. The submitting L1 account is the `tipRecipient`, so the self-finalizer collects the relayer tip and the executor's subsidy. On the desktop launcher the helper page chooses its account after the calldata is built, so the tip and subsidy go to the withdrawal's own recipient instead. Nobody chooses the payee: the burn fixed it. A self-finalize that loses the race to a relayer reverts with `OxidePortal__WithdrawalAlreadyClaimed`. Submission records only `finalizeTxHash`; the tracker's own spent read still moves the record to `done`.

The wallet refuses to self-finalize a link's `claim_to_l1` burn (`isEscrowBurn`: a `source: "paylink"` record that is not a registration). Its recovery data goes to the escrow, so only a relayer, from the finalization request, releases it. The golden-ticket registration burn spends from the recipient's account, so the recipient can release it by hand like any other withdrawal.

The sandbox relayer runs with `--allow-unprofitable`: its EOA pays the gas and the deployment's deposit, withdrawal, and prover subsidies are deployed unfunded. This is sandbox configuration, not production behavior.

## Swap-on-withdraw

A withdrawal that receives USDC, USDT, or ETH, or DAI with ETH for gas (see [Fresh-address withdrawal](#fresh-address-withdrawal)), names a counterfactual `SwapEscrow` as the user payload's recipient instead of the user's address, so the executor pays the escrow.
The same L2 transaction broadcasts the finalization request and a `SwapEscrowFactory.deployAndExecute(args)` L1 operation under a `Balance` condition, which waits for the escrow's DAI. oxide-client's `buildSwapOnWithdraw` builds the escrow's operation; the wallet supplies the escrow nonce.
Once the executor pays the escrow, `deployAndExecute` swaps and pays `relayerTip` to whoever called and sends funds to the recipient.

The wallet prices `relayerTip` off the relayer's own floor. oxide's relayer executes an operation only when the tip covers its `minPayout`, the floor that oxide-client's `quoteL1Operation` computes. The sdk's `SwapOnWithdrawSimulator` calls `quoteL1Operation` on the exact `OperationExecutor.execute` the relayer sends, against current L1 state, and commits to the floor plus a 10% margin (`L1_OPERATION_TIP_MARGIN_BPS`), because the burn is proven and mined before the relayer prices the swap and gas can move in between. Older executors take a four-argument `execute`, so the sdk quotes both calls and keeps the one the executor runs. The relayers of those deployments price about 6% higher, so the margin leaves them about 4% for gas to rise. The relayer keeps the whole tip; nothing above its cost is refunded. A tip below the floor when the relayer prices it defers the swap until gas falls or the relayer's max pending age passes, which the hosted relayers run at two weeks. The amount sheet states the tip and what it was priced on ("Includes $6.72 for L1 gas at 3.4 gwei.").

If the swap does not get executed by relayers users have 2 options:

- **Run the swap yourself**
- **Recover the DAI** with the account the escrow's recovery commitment names.

The escrow commits to `recoveryCommitment = deriveRecoveryCommitment(salt, account)` and releases its DAI to whatever `recoverERC20` names once `account` approves: through ERC-1271 when it has code, else with an EOA `personal_sign`. A signed-in wallet commits to its own Oxide account, with the salt derived from the wallet secret and the escrow nonce (front-core `deriveSwapEscrowRecoverySalt`), so a wallet restored from its secret can still recover. Recovery signs with the account's installed passkey only (front-core `signAccountDigestWithPasskey`); an account that still has only its bootstrap key is refused. A paylink visitor's cash-out has no wallet: it commits to the destination address, salted from the link secret.

Both exits need the escrow args the burn committed to. The wallet writes them to the local withdrawal record before the burn signs, and also sends them as the memo of the burn's recovery data (sdk `withdrawalMemo.ts`: route, recipient, factory, recovery commitment, relayer tip, nonce, and `daiForGas` and `minEthForGas` when nonzero; a Savings move's route, factory, recipient commitment, recovery commitment, relayer tip and nonce). A direct withdrawal's memo is empty. A device that lost its records rebuilds them from its own recovery events (`rebuildWithdrawals` in front-core over the sdk's `createWithdrawEventSource`, run once per page load by the web wallet): every recovered withdrawal through an executor of the scanned portal that the store does not hold becomes an `l2_mined` record with its amount, relayer tip, executor and that executor's fee, and the tracker walks it forward. A memo's escrow args are trusted only when they derive the escrow the burn actually paid, so a rebuilt swap gets its exits back and a rebuilt Savings move becomes a move again (`savingsMoveOfWithdrawal`). Rebuilt records carry no prover tip and no submit-time quote.

The withdraw screens open on a method step. The existing-address branch is a sheet over it at `/withdraw/existing`: press a saved wallet, the connected wallet, or the row a pasted address gets, which leaves once the address clears screening and its history is read, then, for any address the wallet or Ethereum has seen before, a privacy step that names what the address links to and offers the fresh-address branch, then the amount and the review. The wallet's own records answer first, and the Ethereum read is given five seconds before the address reads as unknown. The amount typed is what the recipient should receive, and the route's floor (the withdrawal relayer tip, any prover tip, and on a swap route the swap relayer tip from the live simulation) is burned on top of it: the review shows the floor as the withdrawal fee and the burn as the sending total, and MAX is the balance less the floor, within the per-withdrawal limit, the tip excluded: at MAX, Faster is refused rather than lowering the amount. The floor comes from pricing the burn that carries it, so a change prices the route twice, as the fresh-address withdrawal below does; a quote within a cent of the floor the burn carries does not move it (`settledFloor`), so a swap tip that jitters by atomic units between refreshes never re-prices the burn, and the fee shown is the floor the burn carries.

## Fresh-address withdrawal

A fresh-address withdrawal exits funds to an L1 address the user pastes and the wallet screens for history. It lands the funds as DAI, USDC, USDT or ETH (the user's pick) and, unless the gas share is set to $0, a small share of ETH for gas, so the address can spend without anyone funding it on the public chain. The wallet derives nothing; the address is the user's. The branch is offered only when the manifest names every contract its quotes and burn read: the swap escrow factory (`swapEscrowFactoryV2`), the operation executor, the account factory, the L2 Broadcaster and the plain withdrawal executor. The web wallet runs it from [`features/withdraw/freshAddressGateway.ts`](../../packages/web-wallet/src/features/withdraw/freshAddressGateway.ts).

It is one burn to one swap escrow. On the USDC, USDT and DAI routes the escrow commits to `daiForGas` = the gas share: it swaps that DAI to ETH for the address on the Uniswap V2 DAI/WETH pair, then runs its route on the rest (the DAI route pays the DAI without a swap). On the ETH route the gas share is simply more ETH, since the escrow refuses `daiForGas` there. DAI with a $0 gas share is a direct withdrawal with no escrow. The chips are $0, $1, $5, $10 and $15, all within the escrow's `MAX_DAI_FOR_GAS` (50 DAI). `minEthForGas` is 0: the gas swap is too small to sandwich at a profit, and a floor it missed would revert the whole escrow, funds included, into `recoverable`. A recipient that rejects ETH also reverts the whole escrow; the quote's simulation runs against the real recipient, so such an address fails to price instead.

Everything is added on top of what the recipient should receive: the burn is the typed amount plus the gas share plus the route's floor (the withdrawal relayer tip, the swap relayer tip from the live simulation, and any prover tip; the direct route has no swap tip). The simulation runs the exact escrow, gas swap included, so the swap tip pays for both swaps and the quote names both outputs: the route's and the ETH for gas. The review shows the floor as the withdrawal fee, the gas share as "Arrives as gas" with its ETH estimate, and the sum as the sending total. MAX is the balance less the chip and the floor, within the per-withdrawal limit; it keeps following the chip, the asset and the fee until the amount is edited.

The burn, gas share and floor included, is one withdrawal under the per-withdrawal limit of USD 5,000. The gateway checks it before it screens the address or asks for the signature. The Faster row works as on the balance withdrawal: its tip rides the one burn.

After mining, the record follows the phase machine above and the exits of a swap-on-withdraw. It records `swapDaiForGas` and the quoted `swapEstimatedGasOut`, and the detail sheet shows the gas share beside the route's output.

A store can also hold fresh-address withdrawals run as two burns: a gas leg to an ETH escrow, then a funds leg, each a `WithdrawalRecord` sharing a `groupId` (16 random bytes) with `groupLeg` `gas` or `funds`. The wallet writes no new groups and reads the stored ones: the activity feed shows one row per group with the worst leg's status (or "Funds not sent" while the gas leg went out and no funds leg followed), its detail sheet lists both legs and opens each leg's detail and exits, and the bell shows one row per group (front-core `BridgeNotificationProducer`). A rescan rebuilds each burn as its own record and never regroups them. A group whose funds leg never went out says the funds stayed in the balance; a new withdrawal sends them.

Before the amount step the wallet reads the pasted address on the L1 public client and against local records and names one verdict: looks fresh (zero nonce, zero balance, no code; token transfers are not read, and the card says so), onchain history (a nonce or a balance), contract (code, since the ETH leg pays it with a plain call), withdrew here before (a withdrawal record or a saved recipient names it), or linked to your deposits (a deposit-attested contact). A read that fails, on Ethereum or in the wallet's own stores, leaves the address unknown instead of fresh, unless another read found a link. Every verdict warns and none blocks; the recipient screener that runs on every withdrawal still does.

## Withdrawal to ether.fi

The method step offers "Withdraw to ether.fi" wherever the manifest names the swap escrow factory and the operation executor, since both outputs ride a swap escrow. The sheet links to ether.fi Cash's share-address page (`https://www.ether.fi/app/cash/add/crypto/share-address`), takes the pasted address, and keeps it as the `ether.fi Cash` L1 contact under the `etherfi` provider slug, so the next withdrawal starts from it and a later manual save of the same address merges into it rather than forking a row. The sheet also asks ether.fi whether the address is really one of its deposit addresses. ether.fi deploys each Cash account's deposit contract on Ethereum mainnet through its TopUpSourceFactory (`0xF4e147Db314947fC1275a8CbB6Cde48c510cd8CF`, from cash-v3's `deployments/mainnet/1/deployments.json`) when the account is created, and the factory's `isTopUpContract(address)` answers from the set it deployed, so the check works before the account has ever received funds. The address is the same on every chain, so the mainnet factory is asked on every network: through the wallet's own L1 client on mainnet, and otherwise through a mainnet RPC named by `VITE_ETHEREUM_MAINNET_RPC_URL`, with publicnode's open RPC standing in when none is named. A confirmed address shows as such; one the factory does not know blocks the sheet, since funds sent there would never reach a Cash balance; a read that does not answer within ten seconds warns and lets the user continue. The same factory's `isTokenSupported` confirms the asset rule: USDC and USDT yes, DAI and ETH no. The check lives in [`features/withdraw/etherfiCheck.ts`](../../packages/web-wallet/src/features/withdraw/etherfiCheck.ts).

It then runs the balance withdrawal with the receive picker narrowed to USDC and USDT: ether.fi Cash credits only those two on Ethereum, and the card, the sheet and the amount step all say so. A saved ether.fi row picked from the existing-address sheet is narrowed the same way. The recipient screener still runs. Constants and the availability hook live in [`features/withdraw/etherfi.ts`](../../packages/web-wallet/src/features/withdraw/etherfi.ts).

### Card top-up

Once an ether.fi Cash address is saved and the route is offered, the Main account's home card shows a "Top up card" row. It opens the balance withdrawal to the saved address with the receive picker narrowed to USDC and USDT, on the asset the last top-up to that address paid out (USDC when there is none), under the title "Top up card". The amount step offers preset amounts ($25, $50, $100, $250). A preset opens the review at once, so it is enabled only once the recipient screening clears and the amount fits under the step's maximum. The review adds an Arrives row: the ETA of the chosen speed, "Checking…" while the first speed quote is out, and "Up to 40 min" without one. A "Change amount" link goes back to the amount step.

The row then follows the latest burn to the address that is not failed, a paylink claim or a wallet intent. A burn on its way shows its quoted payout. One that landed in the last day shows what arrived. One whose swap cannot deliver says it needs attention and opens the activity. ether.fi offers no read of the Cash balance, so the low-balance reminder is one the user sets on the row: every week, two weeks or month, counted from the later of setting it and the last top-up. A due reminder outlines the row. The reminder lives in the wallet database. The record reading lives in [`features/withdraw/cardTopUp.ts`](../../packages/web-wallet/src/features/withdraw/cardTopUp.ts) and the row in [`CardTopUpRow.tsx`](../../packages/web-wallet/src/features/withdraw/CardTopUpRow.tsx).

## Enclave co-signature and Portal verification

The user's account authorization and the enclave signature perform different checks. The user authorizes the L2 token burn. The enclave signs the withdrawal effects so the L1 Portal can reject a fabricated or altered release even if someone constructs arbitrary `withdraw` calldata.

For a normal withdrawal, the Portal:

1. Requires the named executor to be a contract, `sha256ToField(userPayload)` to equal the committed `userPayloadHash`, and `proverTip <= amount`, and applies the freeze gate.
2. Rejects an already-spent withdrawal id (`OxidePortal__WithdrawalAlreadyClaimed`), marks it spent, and enforces its `TX_AMOUNT_CAP()` on the amount.
3. Rebuilds the L2→L1 message from the withdrawal content (executor, user payload hash, amount, prover tip, randomness).
4. Loads the archive root for the supplied checkpoint and requires that checkpoint to be proven.
5. Computes the withdrawal message hash, then verifies the ECDSA signature over `sha256(TEE withdrawal-finalization domain || TeeRegistry || archiveRoot || withdrawalId || messageHash)` and requires the recovered signer to be registered on the Portal's `TeeRegistry`.
6. Consumes the Outbox message at the supplied epoch, leaf index, and Merkle path.
7. Keeps the prover tip for the prover's later `claimProverTips`, transfers the rest to the executor, calls `execute(Withdrawal, executionAmount, userPayload, relayerPayload)`, and emits `WithdrawalOrRefund`.

The `PlainWithdrawalExecutor` takes `min(FEE, executionAmount)` for its `BENEFICIARY`, decodes the user payload `(recipient, relayerTip)` and the relayer payload `(tipRecipient)`, pays what is left less `relayerTip` to the recipient and `relayerTip` to `tipRecipient`, and, for a non-zero `tipRecipient`, calls its own `PlainWithdrawalSubsidy` (`SUBSIDY`, the manifest's `withdrawalSubsidy`), which pays `tipRecipient` a gas-priced amount capped per flow and by the subsidy's balance. A reverting executor reverts the whole release and the message stays pending.

The enclave is a protocol co-signer, not a custodian. It cannot redirect a valid user's withdrawal, and it never holds the escrowed ERC-20. The relayer chooses only who takes the tip and which subsidy to claim. The enclave's registration and signing keys are security-sensitive.

Enclaves register on L1, on the `TeeRegistry` the Portal and the L2 token are both bound to. The registry's PCR0 is fixed at construction, and `registerTee` verifies a Nitro attestation through the registry's nitro validator and cert manager before it registers the enclave's signing key and sends an L1→L2 message announcing it. The Portal checks a signer with `isTeeRegistered`; the L2 token and the enclave check a note's signer by finding that registration message in the L1→L2 tree. The wallet's signer is a `RegisteredTeeSigner` carrying the registry address (`loadTeeSigner` over oxide-client's `FleetSigner`), which pins only an enclave whose attestation keys match its registration on the Portal's `TeeRegistry`.

## Freeze and refund paths

Freezing the Portal does not make every unfinished withdrawal fail. Normal `withdraw` remains available for messages from epochs up to and including the recorded freeze epoch. The anchor checkpoint cannot be after the freeze checkpoint. For the freeze epoch, the Outbox proof depth also cannot exceed the checkpoint count recorded at freeze. The remaining refund paths are separate Portal operations, available only while frozen, with distinct witnesses:

- `refundFrozenNotes` proves ownership and refundability of notes against the frozen archive.
- `refundFrozenDeposit` handles a deposit represented in frozen L2 state.
- `refundUnprocessedDeposit` handles an L1→L2 Inbox deposit that was never processed before freeze.

These three refund paths require private witnesses. Each refund names an executor and carries a user payload and a relayer payload; the refund proof's public inputs commit to the executor and the user payload's hash, the enclave co-signs them, and the Portal transfers the full refund amount to the executor and calls it with the refund's flow. Possession of the bundle allows submission but not redirection: anyone can submit it to the Portal, which verifies the proof, signature, membership/nullifier constraints, and payload hash. These are migration and recovery operations, not retries of the ordinary client phase machine.
## Portal caps and launch verification

The same `Caps.sol` deployment controls are described in [SIPA deposits](./sipa-deposits.md#portal-caps-and-launch-configuration). Deposits reduce the refillable global bucket through `_markUsage`; normal withdrawals and post-freeze refunds call `_enforceTxCap` and therefore enforce the Portal's raw-unit `TX_AMOUNT_CAP()` without reducing that deposit bucket. The cap is a per-portal constructor immutable with a public getter, and the counterfactual token's `maxNoteAmount` equals it, so no note holds more than one withdrawal may move. The wallet reads it from the Portal (the web wallet's [`features/token/oxideToken.ts`](../../packages/web-wallet/src/features/token/oxideToken.ts)) and keeps no global copy. No dollar cap should be copied into wallet documentation.

At launch, verify the manifest's token/Portal/`plainWithdrawalExecutor`/`withdrawalSubsidy`/rollup tuple (the executor's `PORTAL` and `SUBSIDY` and the subsidy's `EXECUTOR` must point at them), read the Portal's immutable `RATE()`, `GLOBAL_LIMIT()` and `TX_AMOUNT_CAP()` plus current bucket state at a recorded block, and compare them with the intended deployment inputs. Confirm raw token units against the token decimals and test the configured limits in the launch environment. Deployment-script defaults are fallbacks and do not prove the live configuration.

## Operational edge cases

- There is no relayer HTTP job id or status endpoint. Tracking is an L2 node receipt plus L1 Portal
  read, so a backend status response must never override chain state.
- `l2_mined` can be brief or skipped in presentation when the first tracker tick already sees a
  proven receipt; the persisted ordering still remains monotonic unless the reorg layer explicitly
  demotes it.
- A reorg may demote `finalizing_l1` to `awaiting_proven` or `awaiting_proven` to `l2_mined`. Reorg
  epochs prevent stale writes from moving the record forward. `done`, derived from the L1 spent bit,
  is never demoted.
- A mined burn can be visible before all transaction effects or membership hints are indexed.
  Relayers and clients retry incomplete indexing instead of calling it invalid.
- A release attempt can revert without the withdrawal being invalid: a second submitter loses the race to `OxidePortal__WithdrawalAlreadyClaimed`, and a reverting executor leaves the message pending. The client only completes when the Portal spent bit flips; an attempted release transaction does not prove release.
- The L1 transaction hash is best-effort. The destination balance and Portal spent bit are
  authoritative even when an RPC's scan window cannot recover the explorer link.

For the L1→L2 flow, see [SIPA deposits](./sipa-deposits.md).
