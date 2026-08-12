---
title: Withdrawals
---

# Withdrawals

Withdrawals are the live L2→L1 money rail. The user authorizes a private L2 burn, the transaction publishes enough data for processors to reconstruct its L1 release, the relevant L2 checkpoint becomes proven, and a permissionless processor calls the Oxide Portal through the Atlatl Pool. The wallet operates no production withdrawal relayer; Oxide's hosted processor is the normal path and the wallet observes chain state.

This is the operational companion to [DESIGN.md §2.4.2](../../DESIGN.md#242-withdrawals) and the mobile tracking design in [§3.4](../../DESIGN.md#34-mobile). The behavior below was checked against [`TokenService.exitToL1Private`](../../packages/sdk/src/services/TokenService.ts), [`WithdrawalTrackingService`](../../packages/front-core/src/core/services/bridge/WithdrawalTrackingService.ts), the persisted [withdrawal types](../../packages/front-core/src/core/services/bridge/types.ts), and the sdk's [`L1WithdrawalFinalizationReader`](../../packages/sdk/src/oxide/withdrawalFinalization.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink `5e839cdbfedb7cba359c20efa0324d52ab3af184`. That object does not contain the complete `sipa.md` plus `tipped_withdrawal.md` design-document pair named by ULT-638. The withdrawal design and contract checks used the separate working checkout at revision [`a1294664791d86a3b5b3e9a9da30e4140908cbfd`](https://github.com/aztec-labs-eng/oxide/tree/a1294664791d86a3b5b3e9a9da30e4140908cbfd), specifically [`engineering-design-docs/tipped_withdrawal.md`](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/tipped_withdrawal.md), `Pool.sol`, `OxidePortal.sol`, and `Caps.sol`. The client phase machine and zero-tip policy are taken from the current wallet branch.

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

`TokenService.exitToL1Private` builds the token `withdraw` operation inside the TEE operation pipeline. The current wallet always passes `processorTip = 0` and `proverTip = 0`, both as `u128`-compatible zero values. The recipient therefore receives the full requested amount today. A future withdrawal-fee arrangement is not implemented in the wallet and must not be inferred from the dormant tip fields or from sandbox subsidy settings.

The burn publishes the L1 recipient, amount, both tips, randomness, and enclave signature in the per-withdrawal L2 log. Processors use the log and the transaction effect to reconstruct the Portal payload and membership data. The hosted processor batches candidates and sends `Pool.processWithdrawals*`; the Pool performs reward/subsidy accounting and dispatches each Portal operation, while the Portal remains the custody and validity authority.

## Withdrawal phase machine

The exact successful client progression is:

```text
submitting → l2_mined → awaiting_proven → finalizing_l1 → done
```

| Phase | Meaning | Authoritative evidence |
| --- | --- | --- |
| `submitting` | The user confirmed and the client is validating, signing, proving, or submitting the L2 burn. It is keyed by a local id because an L2 hash may not exist yet. | Local operation/proving state. |
| `l2_mined` | The token `withdraw` burn was included on L2; the record has its L2 tx hash, block number, raw amount, and reorg anchor. | Mined L2 receipt. |
| `awaiting_proven` | The burn is mined but its receipt has not yet reached proven/finalized status. | L2 receipt status below proven. |
| `finalizing_l1` | The L2 receipt is proven or finalized and the client is polling the L1 Portal for release. | Proven/finalized L2 receipt. |
| `done` | The Portal reports the withdrawal id spent, which means the L1 release path completed. The L1 release transaction hash is attached only when it can be resolved unambiguously. | `OxidePortal.$isWithdrawalSpent(withdrawalId) == true`. |

The tracker derives the finalization key lazily because the burn's indexed effect can lag its mined receipt:

```text
withdrawalId = sha256(burnTxHash || computeWithdrawMessageHash(portalContext, withdrawal))
```

The message hash binds the L1 Portal, L2 Portal, rollup version, L1 chain id, and withdrawal content. Failure to find the effect immediately is retryable. Once the id exists, the tracker advances on the L2 receipt, then treats `$isWithdrawalSpent` as the authoritative done signal. The explorer link is cosmetic: it scans `WithdrawFromAztec` logs and verifies that the successful Pool calldata actually carried this withdrawal id, but inability to find one never blocks `done`.

`failed` is a terminal record state outside the successful chain. It is valid for a definitive pre-mine local error or cancellation, and for the explicit reorg edge case where a previously observed burn is proven to have been dropped and cannot return. A transient RPC error, missing index, unproven checkpoint, unavailable processor, dry subsidy reserve, or gas spike after a canonical burn is not `failed`.

## Delayed does not mean failed

`delayed` is a derived presentation, not a persisted phase. It overlays a record that has spent longer than the configured threshold in `l2_mined`, `awaiting_proven`, or `finalizing_l1`; the underlying phase and watcher remain active. “Check again” performs another chain poll. It must never submit a second burn for a canonical post-mine record.

This distinction follows the protocol boundary: after the burn is canonical, the user's L2 funds have been committed to an L1 exit and any processor can finish it. A hosted-relayer outage changes completion time, not validity. Re-burning during that delay could create a second attempt against the same spend and is not the recovery action.

## Permissionless finalization and self-finalization

`Pool.processWithdrawals*` is permissionless. Oxide's hosted processor is a convenience and economics service, not an exclusive actor. A recipient or third party can reconstruct the published withdrawal, wait for its message to become consumable, collect the Portal process data and Pool subsidy context required by the deployed ABI, and submit the same Pool call from its own EOA.

The `*` matters because deployed Pool ABIs have evolved: the current SDK reader recognizes the current floorless `processWithdrawals` shape plus earlier `processWithdrawals` and `processWithdrawalsAllowingSkip` shapes. Self-finalization tooling must use the manifest's Pool/Portal/SubsidyManager tuple and the ABI for that deployment rather than copying calldata from a different revision. The caller pays gas and may receive whatever reward that deployed policy permits, but cannot change the signed recipient or amount.

Zero-tip withdrawals may be uneconomic for an independent processor. Sandbox's `--allow-unprofitable` runner deliberately lets its EOA absorb that gas and uses unfunded deposit/withdrawal SubsidyManagers; that is local parity plumbing, not the production trust model. Lack of a profitable hosted batch is still only a delay because a permissionless self-finalization remains possible.

## Enclave co-signature and Portal verification

The user's account authorization and the enclave signature serve different purposes. The user authorizes the L2 token burn. The enclave co-signs the withdrawal effects so the L1 Portal can reject a fabricated or altered release even if someone constructs arbitrary Pool calldata.

For a normal withdrawal, the Portal:

1. Rejects an already-spent withdrawal id and enforces the deployed per-transaction amount cap.
2. Rebuilds the L2→L1 message from the signed withdrawal content.
3. Loads the archive root for the supplied checkpoint and requires that checkpoint to be proven.
4. Computes the withdrawal message hash, then verifies the ECDSA signature over `sha256(TEE withdrawal-finalization domain || archiveRoot || withdrawalId || messageHash)` and requires the recovered signer to be an active registered enclave.
5. Consumes the Outbox message at the supplied epoch, leaf index, and Merkle path.
6. Marks the id spent and transfers `amount - processorTip - proverTip` to the immutable recipient.

The enclave is therefore a protocol co-signer, not a custodian: it cannot redirect a valid user's withdrawal, and it never holds the escrowed ERC-20. Its registration and key security remain a hard security boundary. For the current architecture, use [DESIGN.md §2.4.2](../../DESIGN.md#242-withdrawals), the version-pinned fleet integration notes in [DESIGN.md §5.5](../../DESIGN.md#55-version-pinning-and-bumps), and the inspected Oxide revision's [Enclave](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/oxide.md#enclave), [TEE registration](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/oxide.md#tee-registration), and [relayer withdrawal flow](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/relayer.md#withdrawal-flow). `docs/bridge/tee-operations.md` predates the current fleet/attestation architecture; ULT-639 is marking it RETIRED/STALE, and it must not be used as a current attestation runbook.

## Freeze and refund paths

A frozen Portal does not turn every unfinished withdrawal into a generic failure. Normal `withdraw` remains available for messages from epochs strictly before the snapshotted freeze epoch. The freeze-epoch and residual-funds paths are separate Portal operations with distinct witnesses:

- `refundWithdrawal` handles a proven L2→L1 withdrawal message at the freeze boundary and retains the withdrawal-style processor/prover incentive shape.
- `refundFrozenNotes` proves ownership and refundability of notes against the frozen archive.
- `refundFrozenDeposit` handles a deposit represented in frozen L2 state.
- `refundUnprocessedDeposit` handles an L1→L2 Inbox deposit that was never processed before freeze.

The latter refund paths require private witnesses. The user generates the appropriate proof, obtains the enclave signature, and publishes a refund bundle containing the operation selector, recipient, amount/tip, refund-specific public inputs, proof data, and signature. Possession of the bundle authorizes submission, not redirection: any processor can submit it through the Pool, while the Portal verifies the proof, signature, membership/nullifier constraints, and recipient. These are migration/recovery rails, not retries of the ordinary client phase machine. For the full witness and incentive shapes, use the pinned Oxide [`tipped_withdrawal.md` “Oxide-Style Portal” section](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/tipped_withdrawal.md#oxide-style-portal) together with the migration design in [DESIGN.md §3.4](../../DESIGN.md#34-mobile).

## Portal caps and launch verification

The same `Caps.sol` deployment controls are described in [SIPA deposits](./sipa-deposits.md#portal-caps-and-launch-configuration). At the inspected Oxide revision the refillable global bucket is consumed by deposits through `_markUsage`; normal withdrawals and post-freeze refunds call `_enforceTxCap` and therefore enforce the generated raw-unit `TX_AMOUNT_CAP` without draining that deposit bucket. No dollar cap should be copied into wallet documentation.

At launch, verify the manifest's token/Portal/Pool/SubsidyManager/rollup tuple, read the Portal's immutable `RATE()` and `GLOBAL_LIMIT()` plus current bucket state at a recorded block, and verify the deployed bytecode/source metadata against the intended generated `TX_AMOUNT_CAP`. Confirm raw token units against the token decimals and exercise boundary behavior in the launch environment. Deployment-script defaults are fallbacks, not evidence of the live policy.

## Operational edge cases

- There is no relayer HTTP job id or status endpoint. Tracking is an L2 node receipt plus L1 Portal read, so a backend status response must never override chain state.
- `l2_mined` can be brief or skipped in presentation when the first tracker tick already sees a proven receipt; the persisted ordering still remains monotonic unless the reorg layer explicitly demotes it.
- A reorg may demote `finalizing_l1` to `awaiting_proven` or `awaiting_proven` to `l2_mined`. Reorg epochs fence stale forward writes. `done`, derived from the L1 spent bit, is never demoted.
- A public withdrawal log can be visible before all transaction effects or membership hints are indexed. Processors and clients retry incomplete indexing instead of calling it invalid.
- A Pool batch can skip or revert an individual operation depending on the deployed ABI. The client only completes when the Portal spent bit flips; mere appearance in attempted Pool calldata is not proof of release.
- The L1 transaction hash is best-effort. The destination balance and Portal spent bit are authoritative even when an RPC's scan window cannot recover the explorer link.

For the forward rail, see [SIPA deposits](./sipa-deposits.md).
