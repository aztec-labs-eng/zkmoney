---
title: Withdrawals
---

# Withdrawals

Withdrawals use the live L2→L1 flow. The user authorizes a private L2 burn that settles into the deployment's `PlainWithdrawalExecutor`, and the same L2 transaction broadcasts the L1 operation that releases it. Once the burn's checkpoint is proven, a relayer calls `OxidePortal.withdraw`; the Portal hands the funds to the executor, which pays the relayer tip and forwards the rest to the recipient. The wallet does not run a production relayer. Oxide's hosted relayer normally releases withdrawals, anyone can submit the same call, and the wallet watches chain state.

The behavior below was verified against
[`TokenService.exitToL1Private`](../../packages/sdk/src/services/TokenService.ts),
[`planWithdrawal`](../../packages/sdk/src/services/plainWithdrawal.ts),
[`WithdrawalTrackingService`](../../packages/front-core/src/core/services/bridge/WithdrawalTrackingService.ts),
the persisted [withdrawal types](../../packages/front-core/src/core/services/bridge/types.ts),
the sdk's
[`L1WithdrawalFinalizationReader`](../../packages/sdk/src/oxide/withdrawalFinalization.ts), and
[`buildWithdrawFinalizationCall`](../../packages/sdk/src/oxide/withdrawFinalizationCall.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink [`9d8858e4b6fd0f1d7d8024fbe532b0659a12f236`](https://github.com/aztec-labs-eng/oxide/tree/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236). All Oxide behavior in this document was checked against that pin, including [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/core/OxidePortal.sol), [`PlainWithdrawalExecutor.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/periphery/PlainWithdrawalExecutor.sol), [`WithdrawalSubsidy.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/periphery/WithdrawalSubsidy.sol), [`Caps.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/core/Caps.sol), and the token's [`withdraw`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/noir-projects/oxide_token_contract/src/main.nr) and [published withdrawal log](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/noir-projects/oxide_token_contract/src/withdrawal.nr). The protocol design is [`engineering-design-docs/withdraw_and_execute.md`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/engineering-design-docs/withdraw_and_execute.md) and the relayer's is [`engineering-design-docs/relayer.md`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/engineering-design-docs/relayer.md). The client phase machine and tip policy come from the wallet code in this repository.

## End-to-end flow

```text
authorize + submit one private L2 tx: token withdraw + release broadcast (+ swap broadcast)
  → burn mined; withdrawal log published; Broadcaster logs the release operation
  → relayer picks up the broadcast and waits for its MessageInOutbox condition
  → checkpoint proven; L2→L1 Outbox message becomes consumable
  → relayer rebuilds OxidePortal.withdraw from the burn tx and submits it
  → Portal checks payload hash, checkpoint, enclave co-signature, Outbox membership, and spent state
  → Portal keeps the prover tip, pays its FPC cut, and hands the rest to PlainWithdrawalExecutor
  → executor pays the relayer tip to the relayer's tipRecipient and the rest to the recipient
  → wallet observes $isWithdrawalSpent(withdrawalId) and marks done
```

## The burn

`TokenService.exitToL1Private` builds the token's `withdraw(from, executor, user_payload_hash, amount, prover_tip, meta, nonce)` inside the TEE operation pipeline; `planWithdrawal` supplies its arguments. The executor is the manifest's `plainWithdrawalExecutor`. The user payload is `(recipient, relayerTip)` with `relayerTip = WITHDRAW_RELAYER_TIP` (0.1 DAI, a flat amount agreed with oxide, declared in `@obsidion/core/constants`), and the token commits only to its `sha256_to_field` hash. `exitToL1Private` and `exitToL1PrivateSponsored` take an optional `proverTip` (default `0`) and burn it as `prover_tip`; the web wallet takes it from the withdrawal quote's fee and stores it on the record (absent when zero), and a swap-on-withdraw plans its escrow net of the same tip. The golden-ticket registration burn carries the tip its review commits: the offered tip when it is worth it and the link still covers the burn, else 0 (see [Golden ticket](../paylink/golden-ticket.md#3-the-burn)). The portal pays the tip through `claimProverTips` to the first prover to post a proof covering the burn's checkpoint, whether or not that proof comes early. What a tip buys is speed: oxide provers post a partial-epoch proof that covers the burn early when the tips they would collect pay for it. The sponsored exit needs no FPC change: the user's `authorize_intents` intent hashes the whole `withdraw` call, tip included. A paylink claimed to L1 (`claim_to_l1`, see [Paylink Contracts](../paylink/paylink-contracts.md#5b-claim-to-l1)) and a vouchered link's exit (`exitPaylinkWithVoucher`) are planned the same way.

At release the Portal keeps the prover tip, skims `min(FPC_FUNDING_CUT, amount - proverTip)` to its FPC funder (nothing while the portal is frozen), and hands the rest to the executor, which pays the relayer tip out of it. The recipient receives `amount - proverTip - cut - relayerTip`. The cut is a per-deployment immutable (zero on the sandbox). A relayer tip above what reaches the executor makes the release revert, so `buildTeeOperation` runs oxide-client's `assertPlainWithdrawals` before the burn; that check needs the Portal's `FPC_FUNDING_CUT` and `$frozen`, which the wallet reads with `readPortalWithdrawalState`. Every withdrawal record carries `relayerTip` and `fpcFundingCut`, so a row can name what the recipient lands.

The burn transaction also broadcasts, through the manifest's `l2Broadcaster`, an L1 operation targeting the Portal: `encodeWithdrawalBroadcast()` calldata (`OxidePortal.withdraw` with zeroed arguments, which the relayer rebuilds in full) under the `MessageInOutbox` condition. Oxide's relayer releases only withdrawals broadcast this way, and it reads the burn from the broadcasting transaction, so the broadcast must ride the burn's own transaction.

The burn publishes a 12-field unencrypted withdrawal log: the siloed publishing tag, executor, user payload hash, amount, prover tip, randomness, the plain-executor user payload (recipient, relayer tip), and the 4-field enclave signature. The token does not constrain the recipient and relayer tip against the payload hash; they reach the log through a temporary capsule ([OX-1700](https://linear.app/aztec-labs/issue/OX-1700/solve-user-payload-data-availability)), and readers rebuild the payload and check its hash (`plainWithdrawalUserPayload`). The burn also delivers a private `Withdraw` event to the withdrawer (`from`, `executor`, `amount`, and a 7-field `meta` passthrough). Because the event names the executor rather than the payee, the wallet writes the recipient into `meta` (TLV type `0x07`; a fresh-address withdrawal adds its group id and leg as types `0x08` and `0x09`, see [Fresh-address withdrawal](#fresh-address-withdrawal)) and reads its own events back to rebuild withdrawal records a device never had (see [Swap-on-withdraw](#swap-on-withdraw)).

### Faster withdrawals

On the balance withdrawal's review step the wallet offers a speed choice: Standard (no tip) and Faster (a prover tip), each with its ETA, and Faster with its cost in DAI. The Withdrawal fee and Sending total rows include the chosen tip, Faster is disabled when the balance cannot cover the tip on top or the tip would put the burn over the per-withdrawal limit, and Confirm waits until the fee on screen was priced with the tip the burn will carry. Standard is the default, and Faster falls back to Standard whenever it stops being offered. Claiming a paylink to L1 offers the same row on its review, with the tip in the Network fee and You receive rows, the burn and the record; on an email link's swap route the tip is fixed with the planned leg, so switching between tipped and untipped re-plans it and asks for the email proof again.

The tip buys an early partial-epoch proof, not a guaranteed one: oxide's provers post it when the tips and prover subsidy of the claims it captures cover its L1 cost, and the portal pays the tip either way. The sdk's `quoteWithdrawalProverTip` prices it with oxide-client's `quoteProverTip` (the relayer's own rule, which values DAI at par with USD) from the L1 gas price, the chain's Chainlink ETH/USD feed, `ProverSubsidy.quoteSubsidy(1)` and the burn's one-based checkpoint index in its epoch, since the proof's gas grows with each checkpoint it covers. The relayer decides minutes after the burn, so the wallet quotes at `PROVER_TIP_GAS_PRICE_BUFFER_BPS` of the gas price it reads and rounds up to a whole cent.

Front-core's `WithdrawalSpeedupEstimator` gives both ETAs from node RPC and recent `L2ProofVerified` logs. Without a tip the burn waits for its epoch's full proof, which lands a measured latency after the epoch ends. A partial proof covers the epoch's prefix up to the burn; the prover proves checkpoints as they land, so it follows the burn's checkpoint by a latency that does not grow with the prefix (a few minutes; calibrated from recent partial proofs, 3 minutes until there are enough), but it builds on the previous epoch's proof and cannot land before it. A burn early in an epoch gains the most, since the full proof is furthest away; a burn in the epoch's last slot still gains the full proof's latency. The tip is fixed before proving starts and proving runs in the browser, so the burn's landing is a window, not a time: the web wallet keeps this device's recent confirm-to-mined durations (`burnTiming.ts`, a wide default before the first burn), and the estimator reports the smallest speedup anywhere in that window. Both ETAs count from the burn's landing: the L2 confirmation ahead of it is the device's proving, not the chain's wait, and a burn's L2 receipt means its checkpoint is already on L1. The wallet re-quotes on the swap quote's cadence while the step is open, since waiting moves the burn later in its epoch. While the first quote is worked out the row reads "Checking…". The Speed row is hidden when the quote or the estimate fails and when the tip is zero (the subsidy already pays for the proof). When the tip would not save `FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS` for certain, the row shows Faster as chosen and closed and the burn carries no tip: it is already as fast as it can be. Otherwise both speeds are listed with their ETAs, and Faster is disabled, with the reason, when the amount would not cover the tip.

Every flow that tips a burn (the balance withdrawal, the fresh-address withdrawal, claiming a paylink to L1 and the golden-ticket registration) takes its choice from `useSpeedChoice`, settles the tip against what it can afford with `useSpeedOutcome`, and shows it with `SpeedRow`; only the default differs, Faster for the golden ticket and Standard elsewhere. The fresh-address withdrawal offers the same row, and Faster tips the funds leg alone. It is the last burn to land, and every proof that releases it releases the gas leg too: in the same epoch the partial proof covers the whole prefix, and across a boundary it cannot land before the gas leg's epoch is fully proven. The funds leg starts once the gas leg is mined, so the decision uses a window for the second burn (`sequentialLanding`: twice one burn's window). The funds leg's fee is priced with the tip, and Faster is disabled when the balance cannot cover it on top or when the tip would put the funds burn over the per-withdrawal limit. MAX never includes the tip, so a maxed amount is never lowered for it: at MAX, Faster is refused instead. Only the first leg's confirm-to-mined time is kept as a sample: the second leg starts after the signature.

The choice is offered on every network. Where no prover acts on tips, a tipped burn finalizes with the full epoch proof like any other.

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
withdrawalId = sha256(burnTxHash || computeWithdrawMessageHash(portalContext, withdrawal))
```

The message hash binds the L1 Portal, L2 Portal, rollup version, L1 chain id, and withdrawal content. Failure to find the effect immediately is retryable. Once the id exists, the tracker advances on the L2 receipt, then treats `$isWithdrawalSpent` as the authoritative done signal. The explorer link is optional: it is the transaction of the Portal's `WithdrawalOrRefund` log with `flow = Withdrawal` and `nullifier = withdrawalId`, and failure to find one never blocks `done`.

`failed` is a terminal record state outside the normal success path. It applies to a definitive pre-mine local error or cancellation, and to the explicit reorg case where a previously observed burn reverted, or still reads dropped five minutes after it first did. One dropped answer is not evidence: a node answers dropped for any hash it has not seen. The record keeps the time of the first dropped answer in `burnDroppedAt` and clears it on any other answer, so the five minutes span page loads. A withdrawal already released on L1 is never failed this way. The reorg failure is the one `failed` that can be undone: if the burn's receipt later shows it included and successful, the record returns to `l2_mined` and tracking resumes. A transient RPC error, missing index, unproven checkpoint, unavailable relayer, unfunded subsidy, or gas spike after a canonical burn is not `failed`.

## Delayed does not mean failed

`delayed` is a UI state calculated from the record, not a persisted phase. It applies when a record has spent longer than the configured threshold in `l2_mined`, `awaiting_proven`, `finalizing_l1`, or `swapping`; the stored phase and watcher remain active. “Check again” performs another chain poll. It must never submit a second burn for a canonical post-mine record.

After the burn is canonical, the user's L2 funds are committed to an L1 exit and anyone can finish it. A hosted-relayer outage changes completion time, not validity. Submitting another burn does not help and could create a second attempt against the same spend.

## Relayed release and self-finalization

`OxidePortal.withdraw` is permissionless. Oxide's relayer normally submits it: it picks up the release broadcast, waits until the burn's message has an Outbox witness, rebuilds the call from the burn transaction (published log, Outbox witness, fresh enclave signature), and fills the relayer payload with its tip recipient and, when configured, the deployment's `WithdrawalSubsidy`. It releases only withdrawals through the deployment's plain withdrawal executor. Relayers simulate and relay only when the payout (relayer tip plus any subsidy) covers their gas, so a withdrawal can sit unreleased while gas is high; it is delayed, not failed.

The web wallet offers a manual release for a proven withdrawal no relayer has released (`selfFinalize` in [`features/withdraw/selfFinalize.ts`](../../packages/web-wallet/src/features/withdraw/selfFinalize.ts)). `buildWithdrawFinalizationCall` assembles it from the burn tx hash alone: it reads the published withdrawal, refuses when the id is already spent or the message has no Outbox witness yet, rebuilds the user payload from the published recipient and relayer tip and checks it against the committed hash, and only then asks the enclave to sign. The submitting L1 account is the `tipRecipient`, and the call claims the manifest's `withdrawalSubsidy`, so the self-finalizer collects the relayer tip and any subsidy. On the desktop launcher the helper page chooses its account after the calldata is built, so the tip and subsidy go to the withdrawal's own recipient instead. Nobody chooses the payee: the burn fixed it. A self-finalize that loses the race to a relayer reverts with `OxidePortal__WithdrawalAlreadyClaimed`. Submission records only `finalizeTxHash`; the tracker's own spent read still moves the record to `done`.

The sandbox relayer runs with `--allow-unprofitable`: its EOA pays the gas and the deployment's deposit, withdrawal, and prover subsidies are deployed unfunded. This is sandbox configuration, not production behavior.

## Swap-on-withdraw

A withdrawal that receives USDC, USDT, or ETH names a counterfactual `SwapEscrow` as the user payload's recipient instead of the user's address, so the executor pays the escrow.
The same L2 transaction broadcasts the release paired with a `SwapEscrowFactory.deployAndExecute(args)` L1 operation (`broadcast_l1_operation_pair_2k`), which waits for the escrow's DAI balance. oxide-client's `buildSwapOnWithdraw` builds both; the wallet supplies the escrow nonce.
Once the executor pays the escrow, `deployAndExecute` swaps and pays `relayerTip` to whoever called and sends funds to the recipient.

The wallet prices `relayerTip` off the relayer's own floor. oxide's relayer executes an operation only when the tip covers its `minPayout`: `(gasUsed + 384) x (baseFee x 1.0625 + min(priorityFee, 0.1 gwei))` converted through the Chainlink ETH/USD feed, where 384 is the calldata gas of a non-zero `minPayout`, 6.25% is its default headroom over the latest base fee (an operator setting), and 0.1 gwei is oxide's `MAX_PRIORITY_FEE_WEI`. oxide-client exports this rule from `l1_operation_quote.js`. The sdk's `SwapOnWithdrawSimulator` simulates the exact `OperationExecutor.execute` the relayer sends against current L1 state and bounds that floor at `(gasEstimate + 384) x (baseFee x 1.125 + 0.1 gwei)`, which holds whatever priority fee the relayer reads. It commits to the bound plus a 10% margin (`SWAP_ON_WITHDRAW_TIP_MARGIN_BPS`), because the burn is proven and mined before the relayer prices the swap and gas can move in between. The relayer keeps the whole tip; nothing above its cost is refunded. A tip below the floor when the relayer prices it defers the swap until gas falls; it never fails it. The amount sheet states the tip and what it was priced on ("Includes $6.72 for L1 gas at 3.4 gwei.").

If the swap does not get executed by relayers users have 2 options:

- **Run the swap yourself**
- **Recover the DAI** with the account the escrow's recovery commitment names.

The escrow commits to `recoveryCommitment = deriveRecoveryCommitment(salt, account)` and releases its DAI to whatever `recoverERC20` names once `account` approves: through ERC-1271 when it has code, else with an EOA `personal_sign`. A signed-in wallet commits to its own Oxide account, with the salt derived from the wallet secret and the escrow nonce (front-core `deriveSwapEscrowRecoverySalt`), so a wallet restored from its secret can still recover. Recovery signs with the account's installed passkey only (front-core `signAccountDigestWithPasskey`); an account that still has only its bootstrap key is refused. A paylink visitor's cash-out has no wallet: it commits to the destination address, salted from the link secret.

Both exits need the escrow args the burn committed to. The wallet writes them to the local withdrawal record before the burn signs, and also sends them in the burn's `Withdraw.meta` (sdk `withdrawMeta.ts`: route, recipient, factory, recovery commitment, relayer tip, nonce, plus the escrow as the address the executor pays). A device that lost its records rebuilds them from its own `Withdraw` events (`rebuildWithdrawals` in front-core, run once per page load by the web wallet): every burn whose meta names its payee becomes an `l2_mined` record the tracker walks forward, and a swap's meta is trusted only when its args derive the escrow the burn actually paid. Rebuilt records carry no submit-time quote, relayer tip, or FPC cut, so the detail sheet shows no fee breakdown for them.

The withdraw screens open on a method step. The existing-address branch is a sheet over it at `/withdraw/existing`: press a saved wallet, the connected wallet, or the row a pasted address gets, which leaves once the address clears screening and its history is read, then, for any address the wallet or Ethereum has seen before, a privacy step that names what the address links to and offers the fresh-address branch, then the amount and the review. The wallet's own records answer first, and the Ethereum read is given five seconds before the address reads as unknown. The amount typed is what the recipient should receive, and the route's floor (the withdrawal relayer tip, the Portal's FPC funding cut, any prover tip, and on a swap route the swap relayer tip from the live simulation) is burned on top of it: the review shows the floor as the withdrawal fee and the burn as the sending total, and MAX is the balance less the floor, within the per-withdrawal limit, the tip excluded: at MAX, Faster is refused rather than lowering the amount. The floor comes from pricing the burn that carries it, so a change prices the route twice, as the fresh-address withdrawal below does; a quote within a cent of the floor the burn carries does not move it (`settledFloor`), so a swap tip that jitters by atomic units between refreshes never re-prices the burn, and the fee shown is the floor the burn carries.

## Fresh-address withdrawal

A fresh-address withdrawal exits funds to an L1 address the user pastes and the wallet screens for history. It lands the funds as DAI, USDC, USDT or ETH (the user's pick) and, unless the gas share is set to $0, a small share of ETH for gas, so the address can spend without anyone funding it on the public chain. The wallet derives nothing; the address is the user's. The gas share rides a swap-on-withdraw route above, and so do funds picked as USDC, USDT or ETH; funds picked as DAI are a direct withdrawal to the address. The branch is offered only when the manifest names every contract its quotes and burns read: the swap escrow factory, the operation executor, the account factory, the L2 Broadcaster and the plain withdrawal executor. The web wallet runs it from [`features/withdraw/freshAddressGateway.ts`](../../packages/web-wallet/src/features/withdraw/freshAddressGateway.ts).

It is two burns because a `SwapEscrow` commits to one route and one recipient (`vendor/oxide/l1-contracts/src/periphery/swap_on_withdraw_feature/SwapEscrow.sol`, the `Args` struct and `execute`), so two assets are two withdrawals (two escrows, or the gas escrow and a direct release when the funds land as DAI) and two burns. One L2 transaction cannot carry both: the relayer resolves every release broadcast of a transaction to that transaction's first published withdrawal (`vendor/oxide/yarn-project/oxide-relayer/src/l1_operations/withdrawal_completion.ts`, `withdrawalIndex: 0`), and the sponsored batch is capped at five calls (sdk `sponsoredTeeOperation.ts`, `MAX_SPONSORED_CALLS`). A single-burn two-asset route is an oxide change.

Everything is added on top of what the recipient should receive. The funds burn is the typed amount plus the picked asset's route floor; the gas burn is the chosen gas share plus the ETH route's floor. A swap route's floor is the withdrawal relayer tip plus the Portal's FPC funding cut plus the swap relayer tip from the live simulation; the direct route's is the first two alone. The gas share is one of fixed dollar chips, each offered whatever the ETH route's floor is, since the floor rides on top of it. The $0 chip sends the funds alone: one burn under its own signature and no group, so the record is an ordinary withdrawal, and the address has to get its gas elsewhere. The review shows both floors as one withdrawal fee, and MAX is the balance less the chip and both floors; it keeps following the chip, the asset and the fee until the amount is edited.

Each burn is its own withdrawal under the per-withdrawal limit of USD 2,500 taken from the balance, fees included. The funds burn, with its floor and any prover tip, can be at most $2,500. The gas burn is counted separately, so the two burns together can take more than $2,500 from the balance. The amount step shows "Max per withdrawal: $2,500 incl. fees". MAX is also capped at the limit less the funds floor. An amount whose funds burn is over the limit shows the limit notice, and Review and Confirm stay disabled. The gateway checks both planned burns before it screens the address or asks for the signature, so an over-limit funds burn is never found after the gas burn is sent. "Send remaining funds" checks the funds burn the same way.

The ETH leg burns first, and the funds leg starts only after the first burn's L2 receipt, so PXE never selects the same notes twice. A first leg that fails before mining stops the flow. A first leg left to chain with a hash but no receipt stops it too, and once that leg mines the group offers "Send remaining funds". A funds leg that fails before its burn is sent leaves a `failed` record, or none when it fails before its record is written, and the same offer, which reruns only the funds leg under the same group id, planned afresh and under its own signature. A funds leg that failed after its burn was sent is not sent again: the burn may still land (the reorg monitor returns a dropped burn to tracking if it shows up), and a second send would burn the funds twice. If the burn never lands, the funds are still in the balance and a new withdrawal sends them. The offer is withheld while the gas burn reads as dropped. The rerun holds the offer's rule against a fresh read of the store when it commits, so a gas burn dropped since the sheet opened stops it. A funds burn that does not go out also mints one bell notification for the group, which opens the group's detail sheet. After mining, each leg follows the phase machine above, and a swap leg the exits of a swap-on-withdraw. The group's detail sheet lists the two legs as rows; a row opens the leg's own detail, which holds its exits. The bell shows one row per group: a leg's running operation while it proves, the group's live row otherwise. Once signed, a withdrawal leaves its sheet and the wallet returns home.

Each burn is its own proof, and one passkey signature covers both. At confirm the wallet plans both burns and signs over both burns' intents (sdk `TokenService.authorizeSponsoredExits`). The gas burn's batch carries the signature and calls the account's `authorize_intents`, which writes the account's intents note. The funds burn's batch carries the same intent list with no account call and no signature: the account's `verify_private_authwit` authorizes its withdraw by membership in the note the gas burn wrote. The funds burn rides the gas burn's sponsor without the subscribe leg, so the FPC its intent names as caller is the one that dispatches it and the subscription nullifier is never replayed. The sheet leaves when the passkey ceremony ends, and the bell carries both burns.

A fresh-address withdrawal is two `WithdrawalRecord`s sharing a `groupId` (16 random bytes) with `groupLeg` `gas` or `funds`. The swap fields stay per record, and a DAI funds leg has none, so every phase, exit, and recovery works per leg unchanged. Both burns carry the pair in `Withdraw.meta` as TLV types `0x08` (group id, 16 bytes) and `0x09` (leg, 1 byte) after any swap entries, 193 of the 217 bytes on a swap burn, so `rebuildWithdrawals` regroups a device's history from chain.

The activity feed shows one row per group with the worst leg's status, or "Funds not sent" while the gas leg went out and no funds leg followed, the total burned, and the first available per-leg exit as its action; its detail sheet lists both legs and opens each leg's detail and exits. The bell shows one in-flight row per group and one terminal notification once both legs are terminal, or once a lone gas leg failed or was recovered, worst phase wins (front-core `BridgeNotificationProducer`).

Before the amount step the wallet reads the pasted address on the L1 public client and against local records and names one verdict: looks fresh (zero nonce, zero balance, no code; token transfers are not read, and the card says so), onchain history (a nonce or a balance), contract (code, since the ETH leg pays it with a plain call), withdrew here before (a withdrawal record or a saved recipient names it), or linked to your deposits (a deposit-attested contact). A read that fails, on Ethereum or in the wallet's own stores, leaves the address unknown instead of fresh, unless another read found a link. Every verdict warns and none blocks; the recipient screener that runs on every withdrawal still does.

## Enclave co-signature and Portal verification

The user's account authorization and the enclave signature perform different checks. The user authorizes the L2 token burn. The enclave signs the withdrawal effects so the L1 Portal can reject a fabricated or altered release even if someone constructs arbitrary `withdraw` calldata.

For a normal withdrawal, the Portal:

1. Requires the named executor to be a contract, `sha256ToField(userPayload)` to equal the committed `userPayloadHash`, and `proverTip <= amount`, and applies the freeze gate.
2. Rejects an already-spent withdrawal id (`OxidePortal__WithdrawalAlreadyClaimed`), marks it spent, and enforces the deployed per-transaction amount cap.
3. Rebuilds the L2→L1 message from the withdrawal content (executor, user payload hash, amount, prover tip, randomness).
4. Loads the archive root for the supplied checkpoint and requires that checkpoint to be proven.
5. Computes the withdrawal message hash, then verifies the ECDSA signature over `sha256(TEE withdrawal-finalization domain || archiveRoot || withdrawalId || messageHash)` and requires the recovered signer to be an active registered enclave.
6. Consumes the Outbox message at the supplied epoch, leaf index, and Merkle path.
7. Keeps the prover tip for the prover's later `claimProverTips`, pays the capped cut to the FPC funder, transfers the rest to the executor, calls `execute(Withdrawal, executionAmount, userPayload, relayerPayload)`, and emits `WithdrawalOrRefund`.

The `PlainWithdrawalExecutor` decodes the user payload `(recipient, relayerTip)` and the relayer payload `(tipRecipient, withdrawalSubsidy)`, pays `executionAmount - relayerTip` to the recipient and `relayerTip` to `tipRecipient`, and, when a subsidy address is given, calls `WithdrawalSubsidy.paySubsidy`, which pays `tipRecipient` a gas-priced amount capped per flow and by the subsidy's balance. A reverting executor reverts the whole release and the message stays pending.

The enclave is a protocol co-signer, not a custodian. It cannot redirect a valid user's withdrawal, and it never holds the escrowed ERC-20. The relayer chooses only who takes the tip and which subsidy to claim. The enclave's registration and signing keys are security-sensitive.
For the current architecture, use the committed Oxide pin's
[Enclave](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/engineering-design-docs/oxide.md#enclave)
and
[TEE registration](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/engineering-design-docs/oxide.md#tee-registration)
sections. `docs/bridge/tee-operations.md` predates the current fleet and attestation architecture.
ULT-639 is marking it RETIRED/STALE, and it must not be used as a current attestation runbook.

## Freeze and refund paths

Freezing the Portal does not make every unfinished withdrawal fail. Normal `withdraw` remains available for messages from epochs up to and including the recorded freeze epoch. The anchor checkpoint cannot be after the freeze checkpoint. For the freeze epoch, the Outbox proof depth also cannot exceed the checkpoint count recorded at freeze. A frozen portal takes no FPC cut. The remaining refund paths are separate Portal operations, available only while frozen, with distinct witnesses:

- `refundFrozenNotes` proves ownership and refundability of notes against the frozen archive.
- `refundFrozenDeposit` handles a deposit represented in frozen L2 state.
- `refundUnprocessedDeposit` handles an L1→L2 Inbox deposit that was never processed before freeze.

These three refund paths require private witnesses. Each refund names an executor and carries a user payload and a relayer payload; the refund proof's public inputs commit to the executor and the user payload's hash, the enclave co-signs them, and the Portal transfers the full refund amount to the executor and calls it with the refund's flow. Possession of the bundle allows submission but not redirection: anyone can submit it to the Portal, which verifies the proof, signature, membership/nullifier constraints, and payload hash. These are migration and recovery operations, not retries of the ordinary client phase machine. Use the committed pin's [`IOxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/core/interfaces/IOxidePortal.sol) and [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/9d8858e4b6fd0f1d7d8024fbe532b0659a12f236/l1-contracts/src/core/OxidePortal.sol) for the exact witness fields and checks. See [the mobile migration integration doc](../state-migration/mobile-migration-integration.md) for the wallet migration design.

## Portal caps and launch verification

The same `Caps.sol` deployment controls are described in [SIPA deposits](./sipa-deposits.md#portal-caps-and-launch-configuration). Deposits reduce the refillable global bucket through `_markUsage`; normal withdrawals and post-freeze refunds call `_enforceTxCap` and therefore enforce the generated raw-unit `TX_AMOUNT_CAP` without reducing that deposit bucket. No dollar cap should be copied into wallet documentation.

At launch, verify the manifest's token/Portal/`plainWithdrawalExecutor`/`withdrawalSubsidy`/rollup tuple (the executor's `PORTAL` and the subsidy's `EXECUTOR` must point at them), read the Portal's immutable `RATE()` and `GLOBAL_LIMIT()` plus current bucket state at a recorded block, and verify the deployed bytecode/source metadata against the intended generated `TX_AMOUNT_CAP`. Confirm raw token units against the token decimals and test the configured limits in the launch environment. Deployment-script defaults are fallbacks and do not prove the live configuration.

## Operational edge cases

- There is no relayer HTTP job id or status endpoint. Tracking is an L2 node receipt plus L1 Portal
  read, so a backend status response must never override chain state.
- `l2_mined` can be brief or skipped in presentation when the first tracker tick already sees a
  proven receipt; the persisted ordering still remains monotonic unless the reorg layer explicitly
  demotes it.
- A reorg may demote `finalizing_l1` to `awaiting_proven` or `awaiting_proven` to `l2_mined`. Reorg
  epochs prevent stale writes from moving the record forward. `done`, derived from the L1 spent bit,
  is never demoted.
- A published withdrawal log can be visible before all transaction effects or membership hints are
  indexed. Relayers and clients retry incomplete indexing instead of calling it invalid.
- A release attempt can revert without the withdrawal being invalid: a second submitter loses the race to `OxidePortal__WithdrawalAlreadyClaimed`, and a reverting executor leaves the message pending. The client only completes when the Portal spent bit flips; an attempted release transaction does not prove release.
- The L1 transaction hash is best-effort. The destination balance and Portal spent bit are
  authoritative even when an RPC's scan window cannot recover the explorer link.

For the L1→L2 flow, see [SIPA deposits](./sipa-deposits.md).
