---
title: Withdrawals
---

# Withdrawals

Withdrawals use the live L2→L1 flow. The user authorizes a private L2 burn, Oxide processes the resulting public withdrawal after its checkpoint is proven, and the wallet tracks the release on L1.

This guide covers zk.money submission, persistence, and tracking behavior. Oxide defines the withdrawal proof, Pool, Portal, enclave, cap, freeze, and refund mechanics; the current Oxide design and implementation are listed in Sources.

## Wallet flow

```text
authorize + submit private L2 withdrawal
  → burn mined and public withdrawal record emitted
  → checkpoint proven; L2→L1 message becomes consumable
  → processor submits the L1 finalization
  → Portal releases the ERC-20
  → wallet observes the spent withdrawal id and marks done
```

`TokenService.exitToL1Private` builds and submits the token withdrawal. The current wallet passes `processorTip = 0` and `proverTip = 0`, so the L1 recipient receives the full requested amount. A future withdrawal-fee policy is not implemented.

The wallet does not run a production withdrawal processor. Oxide normally finalizes the published withdrawal, while the wallet watches the L2 receipt and the L1 Portal.

## Withdrawal phase machine

The normal successful order is:

```text
submitting → l2_mined → awaiting_proven → finalizing_l1 → done
```

| Phase | Meaning | Authoritative evidence |
| --- | --- | --- |
| `submitting` | The user confirmed and the client is validating, signing, proving, or submitting the L2 burn. The record uses a local id because an L2 hash may not exist yet. | Local operation and proving state. |
| `l2_mined` | The burn was included on L2 and the record has its transaction hash, block number, amount, and reorg anchor. | Mined L2 receipt. |
| `awaiting_proven` | The burn is mined but its receipt has not reached proven or finalized status. | L2 receipt status below proven. |
| `finalizing_l1` | The L2 receipt is proven or finalized and the client is polling for the L1 release. | Proven or finalized L2 receipt. |
| `done` | The Portal reports the withdrawal id as spent. The L1 transaction hash is attached only when the reader can resolve it unambiguously. | `OxidePortal.$isWithdrawalSpent(withdrawalId) == true`. |

The tracker derives the finalization key lazily because the indexed burn effect can appear after the mined receipt:

```text
withdrawalId = sha256(burnTxHash || computeWithdrawMessageHash(portalContext, withdrawal))
```

Failure to find the effect immediately is retryable. Once the id is available, the tracker uses the L2 receipt to advance toward `finalizing_l1` and the Portal spent bit as the authoritative `done` signal. Finding the L1 release transaction is optional and never blocks completion.

`failed` is terminal and applies only to a definitive pre-mine error or cancellation, or to an explicitly detected reorg that permanently dropped the burn. Transient RPC errors, incomplete indexing, an unproven checkpoint, processor delay, subsidy availability, and gas prices do not make a canonical withdrawal fail.

## Delays and retries

`delayed` is a derived UI state, not a persisted phase. It appears when a record remains in `l2_mined`, `awaiting_proven`, or `finalizing_l1` beyond the configured threshold. “Check again” polls chain state; it never submits another burn.

After the burn is canonical, the L2 funds are committed to the exit. A processor outage changes completion time, not validity. The client keeps tracking the existing record.

## Permissionless finalization

Oxide finalization is permissionless. A recipient or third party can finalize a published withdrawal using the Pool, Portal, and SubsidyManager tuple from the active manifest and the ABI for that deployment. The SDK reader recognizes the current Pool call and earlier compatible forms, but self-finalization tooling must not reuse calldata from another deployment.

The caller pays L1 gas. Because the current wallet sets both tips to zero, independent processing may be uneconomic. The sandbox runner's `--allow-unprofitable` mode lets its EOA absorb that cost for local testing; it does not describe production behavior. Lack of a profitable processor keeps a withdrawal delayed rather than failed.

## Protocol boundary

The user authorizes the L2 burn; Oxide validates and releases the corresponding L1 funds. This guide does not restate Oxide's enclave signature, proof, cap, or Portal rules.

Freeze refunds and forced migration are separate recovery flows, not retries or phases of the wallet's ordinary withdrawal state machine. Their wallet integration belongs to the mobile migration design, and their protocol behavior belongs to the current Oxide design.

## Reorg and indexing edge cases

- There is no relayer HTTP job id or status endpoint. Chain state is authoritative.
- `l2_mined` can be brief or absent from the rendered UI when the first tracking poll already sees a proven receipt.
- A reorg can demote `finalizing_l1` to `awaiting_proven` or `awaiting_proven` to `l2_mined`. Reorg epochs prevent stale writes from moving the record forward. `done`, which comes from the L1 spent bit, is not demoted.
- A public withdrawal log can appear before all transaction effects or membership data are indexed. Clients and processors retry incomplete data.
- An attempted Pool batch does not prove release. The client completes only when the Portal spent bit changes.
- The L1 transaction hash is best-effort. The destination balance and Portal spent bit remain authoritative when an RPC cannot recover the explorer link.

## Sources

### zk.money

- [Bridge withdrawal design](../../DESIGN.md#242-withdrawals)
- [Mobile architecture and tracking design](../../DESIGN.md#34-mobile)
- [`TokenService.exitToL1Private`](../../packages/sdk/src/services/TokenService.ts)
- [`WithdrawalTrackingService`](../../packages/front-core/src/core/services/bridge/WithdrawalTrackingService.ts)
- [`WithdrawalStorage`](../../packages/front-core/src/core/services/bridge/WithdrawalStorage.ts)
- [Persisted withdrawal types](../../packages/front-core/src/core/services/bridge/types.ts)
- [Withdrawal manifest wiring](../../packages/front-core/src/core/services/bridge/withdrawalWiring.ts)
- [`L1WithdrawalFinalizationReader`](../../packages/sdk/src/oxide/withdrawalFinalization.ts)
- [Mobile withdrawal orchestration](../../packages/mobile/wallet-mobile/src/hooks/useWithdrawFlow.ts)
- [Sandbox Oxide processor runner](../../packages/backend/oxide-relayer/run.sh)
- [Mobile migration integration](../state-migration/mobile-migration-integration.md)
- [L1→L2 SIPA deposits](./sipa-deposits.md)

### Oxide

- [Pinned Oxide revision `f5ddda36dbad5873309ed25e43e486c4999037c6`](https://github.com/aztec-labs-eng/oxide/tree/f5ddda36dbad5873309ed25e43e486c4999037c6)
- [Withdrawal design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/oxide.md#withdrawal)
- [Forced rollup migration design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/oxide.md#forced-rollup-migration)
- [L1 recovery operations](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/l1_operations.md)
- [`Pool.sol`](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/l1-contracts/src/periphery/Pool.sol)
- [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/l1-contracts/src/core/OxidePortal.sol)
