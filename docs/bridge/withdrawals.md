---
title: Withdrawals
---

# Withdrawals

Withdrawals use the live L2→L1 flow. The user authorizes a private L2 burn, the transaction
publishes enough data for processors to reconstruct its L1 release, the relevant L2 checkpoint
becomes proven, and a permissionless processor calls the Oxide Portal through the Atlatl Pool. The
wallet does not run a production withdrawal relayer. Oxide's hosted processor normally finalizes
withdrawals, and the wallet watches chain state.

The behavior below was verified against
[`TokenService.exitToL1Private`](../../packages/sdk/src/services/TokenService.ts),
[`WithdrawalTrackingService`](../../packages/front-core/src/core/services/bridge/WithdrawalTrackingService.ts),
the persisted [withdrawal types](../../packages/front-core/src/core/services/bridge/types.ts), and
the sdk's
[`L1WithdrawalFinalizationReader`](../../packages/sdk/src/oxide/withdrawalFinalization.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink
[`af3f5e94835216ba3340be46fd7a684997fc61f6`](https://github.com/aztec-labs-eng/oxide/tree/af3f5e94835216ba3340be46fd7a684997fc61f6).
All Oxide contract behavior in this document was checked against that pin, including
[`Pool.sol`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/l1-contracts/src/periphery/Pool.sol),
[`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/l1-contracts/src/core/OxidePortal.sol),
and
[`Caps.sol`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/l1-contracts/src/core/Caps.sol).
The pin also contains
[`engineering-design-docs/sipa.md`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/engineering-design-docs/sipa.md).
Oxide `main` deleted `engineering-design-docs/tipped_withdrawal.md` when it removed strict
`processWithdrawals` and `RewardFloors`. The copy retained at revision
[`a1294664791d86a3b5b3e9a9da30e4140908cbfd`](https://github.com/aztec-labs-eng/oxide/tree/a1294664791d86a3b5b3e9a9da30e4140908cbfd)
on the `v4` branch provides historical Atlatl design context only. It is not a v5 specification and
does not define current contract behavior. The client phase machine and tip policy come from the
wallet code in this repository.

## End-to-end flow

```text
authorize + submit private L2 withdraw
  → burn mined and public withdrawal record emitted
  → checkpoint proven; L2→L1 Outbox message becomes consumable
  → processor submits Pool.processWithdrawals*
  → Portal checks checkpoint, enclave co-signature, Outbox membership, and spent state
  → Portal releases the L1 ERC-20
  → wallet observes $isWithdrawalSpent(withdrawalId) and marks done
```

`TokenService.exitToL1Private` builds the token `withdraw` operation inside the TEE operation
pipeline. The wallet passes `processorTip = WITHDRAW_PROCESSOR_TIP` (a flat amount agreed with
oxide, declared in `@obsidion/core/constants`) and `proverTip = 0`. The portal deducts the processor
tip from the amount at release, so the recipient receives `amount - WITHDRAW_PROCESSOR_TIP`. A
paylink claimed to L1 (`claim_to_l1`, see
[Paylink Contracts](../paylink/paylink-contracts.md#5b-claim-to-l1)) takes both tips as caller
parameters and applies the same deduction; a vouchered link's exit (`exitPaylinkWithVoucher`, paid
by the escrow's own ClaimFPC voucher) passes the same processor tip.

The burn publishes the L1 recipient, amount, both tips, randomness, and enclave signature in the
per-withdrawal L2 log. Processors use the log and the transaction effect to reconstruct the Portal
payload and membership data. The burn also delivers a private `Withdraw` event to the withdrawer (`from`, `l1_recipient`, `amount`, and a 7-field `meta` passthrough); the wallet reads its own events back to rebuild withdrawal records a device never had (see [Swap-on-withdraw](#swap-on-withdraw)). The hosted processor batches candidates and sends
`Pool.processWithdrawals*`; the Pool performs reward/subsidy accounting and dispatches each Portal
operation, while the Portal enforces custody and validity.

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
| `swapping` | Swap-on-withdraw only. The Portal released the DAI to the withdrawal's swap escrow and the client is watching the escrow for a relayer's `SwapEscrowFactory.deploy`. | `$isWithdrawalSpent == true` on a record that burned to an escrow; the escrow still holds DAI. |
| `recoverable` | Swap-on-withdraw only. The escrow holds DAI its route cannot deliver: a `deployAndExecute` simulation reverts (the fill would miss the slippage floor, or the ETH recipient rejects ETH). `recoverERC20` is the exit. Returns to `swapping` if a later simulation fills. | Escrow DAI balance above zero and `eth_call factory.deployAndExecute(args)` reverting. |
| `recovered` | Swap-on-withdraw only. The user's `recoverERC20` moved the escrow's DAI to the address they chose. Terminal. | Confirmed recovery receipt, or an emptied deployed escrow with a `SwapEscrowRecovered` log. |
| `done` | The L1 payout completed: the Portal reports the withdrawal id spent on a direct withdrawal, or the escrow ran its swap on a swap-on-withdraw. The L1 release transaction hash is attached only when it can be resolved unambiguously. | `OxidePortal.$isWithdrawalSpent(withdrawalId) == true`, plus an emptied deployed escrow (`SwapEscrowExecuted`) on a swap. |

The tracker derives the finalization key lazily because the burn's indexed effect can lag its mined
receipt:

```text
withdrawalId = sha256(burnTxHash || computeWithdrawMessageHash(portalContext, withdrawal))
```

The message hash binds the L1 Portal, L2 Portal, rollup version, L1 chain id, and withdrawal
content. Failure to find the effect immediately is retryable. Once the id exists, the tracker
advances on the L2 receipt, then treats `$isWithdrawalSpent` as the authoritative done signal. The
explorer link is optional: it scans `WithdrawFromAztec` logs and verifies that the successful Pool
calldata carried this withdrawal id, but failure to find one never blocks `done`.

`failed` is a terminal record state outside the normal success path. It applies to a definitive
pre-mine local error or cancellation, and to the explicit reorg case where a previously observed
burn is proven to have been dropped and cannot return. A transient RPC error, missing index,
unproven checkpoint, unavailable processor, empty subsidy reserve, or gas spike after a canonical
burn is not `failed`.

## Delayed does not mean failed

`delayed` is a UI state calculated from the record, not a persisted phase. It applies when a record has spent longer than the configured threshold in `l2_mined`, `awaiting_proven`, `finalizing_l1`, or `swapping`; the stored phase and watcher remain active. “Check again” performs another chain poll. It must never submit a second burn for a canonical post-mine record.

After the burn is canonical, the user's L2 funds are committed to an L1 exit and any processor can
finish it. A hosted-relayer outage changes completion time, not validity. Submitting another burn
does not help and could create a second attempt against the same spend.

## Permissionless finalization and self-finalization

`Pool.processWithdrawals*` is permissionless. Oxide's hosted processor normally performs this work,
but it is not the only allowed processor. A recipient or third party can reconstruct the published
withdrawal, wait for its message to become consumable, collect the Portal process data and Pool
subsidy context required by the deployed ABI, and submit the same Pool call from its own EOA.

Deployed Pool ABIs have changed over time. The current SDK reader recognizes the current
`processWithdrawals` shape without a floors argument, plus earlier `processWithdrawals` and
`processWithdrawalsAllowingSkip` shapes. Self-finalization tooling must use the manifest's
Pool/Portal/SubsidyManager tuple and the ABI for that deployment rather than copying calldata from a
different revision. The caller pays gas and may receive any reward allowed by that deployment, but
cannot change the signed recipient or amount.

Withdrawals whose tip is below a processor's cost may be uneconomic for it. Sandbox's
`--allow-unprofitable` runner lets its EOA pay that gas and uses unfunded deposit/withdrawal
SubsidyManagers. This is sandbox configuration, not production behavior. If no hosted batch is
profitable, the withdrawal is still delayed rather than failed because anyone can finalize it.

## Swap-on-withdraw

A withdrawal that receives USDC, USDT, or ETH withdraws to a counterfactual `SwapEscrow` instead of the recipient.
The same L2 transaction broadcasts a `SwapEscrowFactory.deployAndExecute(args)` L1 operation for oxide's relayers.
Once the Portal releases the DAI, `deployAndExecute` swaps and pays `relayerTip` to whoever called and sends funds to the recipient.

### Relayer tip

`relayerTip` is priced per withdrawal by simulating the relayer's own transaction (sdk `SwapOnWithdrawSimulator`, driven by the web wallet's `useSwapSimulation`). The relayer executes an operation only when its payout clears the break-even of the exact transaction it sends: `gasLimit = eth_estimateGas(OperationExecutor.execute) × 1.2 + 384`, `maxFeePerGas = baseFee × 1.125 + maxPriorityFeePerGas × 1.2`, and `minPayout = gasLimit × maxFeePerGas` converted to DAI through the Chainlink ETH/USD feed (`oxide-relayer/src/l1_operations/submitter.ts`, `atlatl-js`). The wallet runs that same `execute(factory, deployAndExecute(args), DAI, 0)` as an `eth_estimateGas` against current L1 state, with the counterfactual escrow funded by a state override of the token's `balanceOf` slot (found at runtime, so mainnet DAI and the sandbox `TestERC20` price alike), prices it with the relayer's buffers and the escrow's `ETH_USD_FEED` (rejected when older than an hour), and commits to 1.5× the break-even (`SWAP_ON_WITHDRAW_TIP_MARGIN_BPS`). One more `eth_call` — Multicall3 `aggregate3([balanceOf(recipient), deployAndExecute(args), balanceOf(recipient)])` under the same override, `getEthBalance` on the ETH route — runs the swap with the final tip and yields the exact payout, which is the estimate the form shows and the record keeps as `swapEstimatedOut`.

The form re-simulates every 30 s while a swap route is selected, feeding the previous tip back so the gas estimate converges on the real send, shows the all-in fee with the tip inside it, warns once the tip exceeds 20% of the amount, and closes the route ("Swap fee unavailable, withdraw DAI instead") when the simulation fails — there is no fallback value, because a tip nobody simulated is one the relayer may never act on. The tip on screen at confirm is the one `planSwapOnWithdraw` commits the escrow address to; nothing downstream can change it.

A tip below the relayer's floor is never a failure: an unprofitable operation is deferred and re-quoted every relayer poll (30 s) for as long as it stays pending, so falling gas eventually clears it, and the self-run path below pays out regardless of the tip.

If the swap does not get executed by relayers users have 2 options:

- **Run the swap yourself**
- **Recover the DAI** using the recovery address.

Both need the escrow args the burn committed to, and the recovery key is derived from the wallet secret and the escrow nonce. The wallet writes the args to the local withdrawal record before the burn signs, and also sends them in the burn's `Withdraw.meta` (sdk `withdrawMeta.ts`: route, recipient, factory, recovery address, relayer tip, nonce). A device that lost its records rebuilds them from its own `Withdraw` events (`rebuildWithdrawals` in front-core, run once per page load by the web wallet): every burn becomes an `l2_mined` record the tracker walks forward, and a swap's meta is trusted only when its args derive the escrow the burn actually paid. Rebuilt records carry no submit-time quote or FPC cut, so the detail sheet shows no fee breakdown for them.

## Enclave co-signature and Portal verification

The user's account authorization and the enclave signature perform different checks. The user
authorizes the L2 token burn. The enclave signs the withdrawal effects so the L1 Portal can reject a
fabricated or altered release even if someone constructs arbitrary Pool calldata.

For a normal withdrawal, the Portal:

1. Rejects an already-spent withdrawal id and enforces the deployed per-transaction amount cap.
2. Rebuilds the L2→L1 message from the signed withdrawal content.
3. Loads the archive root for the supplied checkpoint and requires that checkpoint to be proven.
4. Computes the withdrawal message hash, then verifies the ECDSA signature over
   `sha256(TEE withdrawal-finalization domain || archiveRoot || withdrawalId || messageHash)` and
   requires the recovered signer to be an active registered enclave.
5. Consumes the Outbox message at the supplied epoch, leaf index, and Merkle path.
6. Marks the id spent and transfers `amount - processorTip - proverTip` to the immutable recipient.

The enclave is a protocol co-signer, not a custodian. It cannot redirect a valid user's withdrawal,
and it never holds the escrowed ERC-20. Its registration and signing keys are security-sensitive.
For the current architecture, use the committed Oxide pin's
[Enclave](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/engineering-design-docs/oxide.md#enclave)
and
[TEE registration](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/engineering-design-docs/oxide.md#tee-registration)
sections. `docs/bridge/tee-operations.md` predates the current fleet and attestation architecture.
ULT-639 is marking it RETIRED/STALE, and it must not be used as a current attestation runbook.

## Freeze and refund paths

Freezing the Portal does not make every unfinished withdrawal fail. At the committed Oxide pin,
normal `withdraw` remains available for messages from epochs up to and including the recorded freeze
epoch. The anchor checkpoint cannot be after the freeze checkpoint. For the freeze epoch, the Outbox
proof depth also cannot exceed the checkpoint count recorded at freeze. The separate
`refundWithdrawal` operation described at revision `a1294664791d86a3b5b3e9a9da30e4140908cbfd` does
not exist at the committed pin; its freeze-boundary case is handled by normal `withdraw` there. The
remaining refund paths are separate Portal operations with distinct witnesses:

- `refundFrozenNotes` proves ownership and refundability of notes against the frozen archive.
- `refundFrozenDeposit` handles a deposit represented in frozen L2 state.
- `refundUnprocessedDeposit` handles an L1→L2 Inbox deposit that was never processed before freeze.

These three refund paths require private witnesses. The user generates the appropriate proof,
obtains the enclave signature, and publishes a refund bundle containing the operation selector,
recipient, amount/tip, refund-specific public inputs, proof data, and signature. Possession of the
bundle allows submission but not redirection: any processor can submit it through the Pool, while
the Portal verifies the proof, signature, membership/nullifier constraints, and recipient. These are
migration and recovery operations, not retries of the ordinary client phase machine. Use the
committed pin's
[`IOxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/l1-contracts/src/core/interfaces/IOxidePortal.sol)
and
[`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/af3f5e94835216ba3340be46fd7a684997fc61f6/l1-contracts/src/core/OxidePortal.sol)
for the exact witness fields and checks. The
[`tipped_withdrawal.md` “Oxide-Style Portal” section](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/tipped_withdrawal.md#oxide-style-portal)
on the `v4` branch provides historical context. Its separate `refundWithdrawal` path does not exist
at the committed v5 pin. See
[the mobile migration integration doc](../state-migration/mobile-migration-integration.md) for the
wallet migration design.

## Portal caps and launch verification

The same `Caps.sol` deployment controls are described in
[SIPA deposits](./sipa-deposits.md#portal-caps-and-launch-configuration). At the committed Oxide
pin, deposits reduce the refillable global bucket through `_markUsage`; normal withdrawals and
post-freeze refunds call `_enforceTxCap` and therefore enforce the generated raw-unit
`TX_AMOUNT_CAP` without reducing that deposit bucket. No dollar cap should be copied into wallet
documentation.

At launch, verify the manifest's token/Portal/Pool/SubsidyManager/rollup tuple, read the Portal's
immutable `RATE()` and `GLOBAL_LIMIT()` plus current bucket state at a recorded block, and verify
the deployed bytecode/source metadata against the intended generated `TX_AMOUNT_CAP`. Confirm raw
token units against the token decimals and test the configured limits in the launch environment.
Deployment-script defaults are fallbacks and do not prove the live configuration.

## Operational edge cases

- There is no relayer HTTP job id or status endpoint. Tracking is an L2 node receipt plus L1 Portal
  read, so a backend status response must never override chain state.
- `l2_mined` can be brief or skipped in presentation when the first tracker tick already sees a
  proven receipt; the persisted ordering still remains monotonic unless the reorg layer explicitly
  demotes it.
- A reorg may demote `finalizing_l1` to `awaiting_proven` or `awaiting_proven` to `l2_mined`. Reorg
  epochs prevent stale writes from moving the record forward. `done`, derived from the L1 spent bit,
  is never demoted.
- A public withdrawal log can be visible before all transaction effects or membership hints are
  indexed. Processors and clients retry incomplete indexing instead of calling it invalid.
- A Pool batch can skip or revert an individual operation depending on the deployed ABI. The client
  only completes when the Portal spent bit flips; inclusion in attempted Pool calldata does not
  prove release.
- The L1 transaction hash is best-effort. The destination balance and Portal spent bit are
  authoritative even when an RPC's scan window cannot recover the explorer link.

For the L1→L2 flow, see [SIPA deposits](./sipa-deposits.md).
