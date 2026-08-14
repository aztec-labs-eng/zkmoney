---
title: SIPA Deposits
---

# SIPA deposits

SIPA stands for Segregated Incoming Payment Address. It is the live L1→L2 deposit flow: a sender funds a fresh counterfactual L1 address, a processor sweeps the funds into Aztec, and the recipient's wallet discovers and stores the settled deposit.

This guide covers zk.money client behavior. Oxide defines the address, proof, contract, fee, and bridge mechanics; the current Oxide design and implementation are listed in Sources.

## Wallet flow

```text
resolve name → counterfactual SIPA address
             → fund address on L1
             → publish/discover private SIPANote on L2
             → sweep into the L1→L2 bridge
             → wait for message settlement
             → run store_deposit in the recipient PXE
             → show the balance; consume the deposit on a later spend
```

The wallet rejects a zero resolution result and resolves a fresh address for every deposit instead of caching an old address. The self-deposit path can derive the address locally and submit a resolution proof through ClaimFPC's `broadcast_sipa_with_proof`; both paths publish the same type of `SIPANote`.

At startup, `setupSipaDiscovery` selects the resolver whose Pool and fee store match the active manifest. It registers that resolver's L2 address as a PXE sender and registers the generation-correct `SIPABroadcaster` instance and artifact. An older on-chain resolver record must not override the active manifest.

The note contains `shared_secret_salt` and `resweepable`, which let the wallet derive the counterfactual address and recovery key. The note is only a discovery signal: its presence does not prove that the address was funded or swept. Funding may also arrive before the PXE discovers the note.

## Deposit phase machine

The normal successful order is:

```text
resolved → funding → funded → broadcast → sweeping → pendingClaim → claimed
```

| Phase | Meaning | Transition evidence |
| --- | --- | --- |
| `resolved` | This device resolved the name to a non-zero SIPA address. Self-initiated deposits only; the record remains hidden until a transfer starts. | Successful resolution. |
| `funding` | The sender's L1 ERC-20 transfer was broadcast and is waiting for its receipt. Self-initiated deposits only. | Funding transaction hash. |
| `funded` | The sender's L1 transfer receipt succeeded. Self-initiated deposits only. | Successful L1 receipt. |
| `broadcast` | The PXE discovered the resolver or self-broadcast `SIPANote`. This is the first phase for a normal third-party deposit. | Decoded private note from the registered broadcaster and sender. |
| `sweeping` | The SIPA has a positive balance above the current flat fee and no completed sweep has been stored. | L1 balance and fee reads show `balance > fee`. |
| `pendingClaim` | Matching sweep and bridge deposit events were found, but the L1→L2 message is not settled. | Inbox index, message key, and an unready settlement read. |
| `claimed` | `store_deposit` succeeded in the recipient PXE and the net amount is balance-visible. This is terminal unless a reorg explicitly demotes it for another store attempt. | Successful utility simulation or reconciliation showing the deposit was already stored. |
| `failed` | A self-initiated funding transaction definitively reverted before the deposit became sweepable or recoverable. This is terminal. | Failed funding receipt. |
| `recoverable` | Tokens remain at an address that the normal sweep cannot process, including a positive balance at or below the fee floor. | An unsweepable positive L1 balance. |
| `recovered` | `recoverERC20` moved the full token balance to the selected L1 target. This is terminal. | Successful L1 recovery receipt. |

Records may skip phases. Third-party deposits start at `broadcast`, and funding receipts, note discovery, and sweep events can arrive in a different order. Funding receipt handlers only write `funded` while the record is still `resolved` or `funding`, so a late callback cannot move a more advanced record backward.

`claimed` is a wallet phase name, not an L2 claim transaction. `TokenService.claimSweptDeposit` runs the `store_deposit` utility simulation locally without gas or proving. The token contract consumes the stored deposit only when a later transfer or withdrawal needs it.

## Recovery and self-processing

Before the wallet finds a sweep event, it displays the gross L1 balance. After the event, it records the net bridged amount. A balance at or below the fee floor, or another condition that prevents a normal sweep, moves the record to `recoverable` instead of causing endless retries. The wallet derives the recovery signer from the note secret and submits `recoverERC20` for a user-selected L1 target.

Oxide normally processes production deposits, but the wallet can build a permissionless self-sweep with `buildSipaSweepCall`:

- If the SIPA is still counterfactual, the call deploys and sweeps it atomically through Multicall3.
- If the SIPA is already deployed, the call invokes its sweep directly.
- The connected L1 wallet pays gas. The ordinary event-sync path still advances the record through `pendingClaim` and `claimed`.

A `resweepable` address can receive later top-ups. The wallet keeps scanning known addresses, deduplicates deposits by inbox index, and stores each sweep separately. Fresh resolution remains the default because reusing an address makes its L1 activity easier to link.

## Retry and reorg handling

`syncSipaDeposits` pages discovered notes, derives their addresses, scans bounded L1 ranges for sweep events, matches the corresponding bridge deposits, waits for settlement, and stores ready deposits. The cursor overlaps recent blocks for reorg safety and does not advance beyond the oldest unresolved sweep. Stored inbox indexes make repeated scans idempotent.

Active `sweeping` and `pendingClaim` records are scanned more often than settled or old inactive records. A failure for one note, RPC call, or temporarily missing event is retried without blocking unrelated deposits.

The SIPA address and note secret must remain available for recovery. Failure to discover a funded address means the wallet is missing the note; it does not mean the ERC-20 moved elsewhere.

## Sources

### zk.money

- [Bridge design](../../DESIGN.md#24-l1l2-token-bridge)
- [SIPA discovery design](../../DESIGN.md#344-sipa-deposit-note-discovery-setup)
- [`SIPADepositStore`](../../packages/front-core/src/core/services/deposits/SIPADepositStore.ts)
- [`setupSipaDiscovery`](../../packages/front-core/src/oxide/sipaDiscovery.ts)
- [`syncSipaDeposits`](../../packages/front-core/src/oxide/sipaClaims.ts)
- [SIPA claim, recovery-call, and self-sweep builders](../../packages/sdk/src/services/sipaClaim.ts)
- [CCIP-Read resolution](../../packages/sdk/src/services/sipaResolve.ts)
- [Self-resolution](../../packages/sdk/src/services/sipaSelfResolve.ts)
- [ClaimFPC sponsored-call builder](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts)
- [`recoverERC20` wallet integration](../../packages/front-core/src/oxide/sipaRecovery.ts)
- [`TokenService.claimSweptDeposit`](../../packages/sdk/src/services/TokenService.ts)
- [Mobile deposit orchestration](../../packages/mobile/wallet-mobile/src/hooks/useSIPADepositFlow.ts)
- [L2→L1 withdrawals](./withdrawals.md)

### Oxide

- [Pinned Oxide revision `5e839cdbfedb7cba359c20efa0324d52ab3af184`](https://github.com/aztec-labs-eng/oxide/tree/5e839cdbfedb7cba359c20efa0324d52ab3af184)
- [SIPA design](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/engineering-design-docs/sipa.md)
- [`AccountRegistry.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/AccountRegistry.sol)
- [`SIPA.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/SIPA.sol)
- [`Pool.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/Pool.sol)
- [`DepositFeeStore.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/DepositFeeStore.sol)
- [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/core/OxidePortal.sol)
- [`SIPABroadcaster`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/noir-projects/sipa_broadcaster_contract/src/main.nr)
