---
title: SIPA Deposits
---

# SIPA deposits

SIPA is the live L1→L2 deposit rail. A sender resolves a fresh counterfactual L1 address, transfers the supported ERC-20 to it, and a permissionless processor deploys and sweeps that address through the Oxide Pool and Portal. The recipient discovers a private L2 notification, records the settled deposit locally, and lazily consumes it in a later transfer or withdrawal.

This is the operational companion to [DESIGN.md §2.4](../../DESIGN.md#24-l1l2-token-bridge) and [§3.4.4](../../DESIGN.md#344-sipa-deposit-note-discovery-setup). The behavior below was checked against the current wallet implementation, including [`SIPADepositStore`](../../packages/front-core/src/core/services/deposits/SIPADepositStore.ts), [`syncSipaDeposits`](../../packages/front-core/src/oxide/sipaClaims.ts), the [SIPA claim and self-sweep builders](../../packages/sdk/src/services/sipaClaim.ts), [CCIP-Read resolution](../../packages/sdk/src/services/sipaResolve.ts), and [`recoverERC20` orchestration](../../packages/front-core/src/oxide/sipaRecovery.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink `5e839cdbfedb7cba359c20efa0324d52ab3af184`. That object contains `engineering-design-docs/sipa.md` but not `engineering-design-docs/tipped_withdrawal.md`, so it does not contain the complete design-document pair named by ULT-638. The Oxide design and contract checks for these live-rail docs used the separate working checkout at revision [`a1294664791d86a3b5b3e9a9da30e4140908cbfd`](https://github.com/aztec-labs-eng/oxide/tree/a1294664791d86a3b5b3e9a9da30e4140908cbfd), specifically [`engineering-design-docs/sipa.md`](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/sipa.md), `Registry.sol`, `SIPA.sol`, `Pool.sol`, `OxidePortal.sol`, and `Caps.sol`. Where the wallet branch has moved beyond that Oxide document—for example `SIPANote { shared_secret_salt, resweepable }` and the proof-gated self-broadcast path—this document follows the verified code in this repository.

## End-to-end flow

```text
resolve name → counterfactual SIPA address
             → fund address on L1
             → publish/discover private SIPANote on L2
             → deploy + sweep through Pool and Portal on L1
             → wait for the L1→L2 message to settle
             → store_deposit simulation in the recipient PXE
             → balance visible; deposit consumed lazily by a later spend
```

There are three separate boundaries in that sequence:

- The Registry resolution proves which counterfactual address belongs to the recipient and the selected deployment.
- `SIPABroadcaster` tells the recipient which address to watch; it never moves the ERC-20.
- The L1 SIPA, Pool, and Portal move the token and enqueue the L1→L2 message. Until that sweep succeeds, the token remains at the L1 SIPA address.

## Resolution and proof verification

For the CCIP-Read path, the sender calls the L1 Registry's ENSIP-10 `resolve`. The Registry loads the user and resolver records, selects the resolver URL, and reverts with the standard EIP-3668 `OffchainLookup`. Viem performs the HTTP lookup and calls `resolveWithProof(response, extraData)` automatically.

The gateway response is not accepted on trust. `Registry.resolveWithProof` decodes a proof and public inputs, calls the configured verifier on chain, checks that the proof's day is within the boundary-grace window, binds the proven user public key and L2 address to the Registry's user record, binds the proven resolver public key to the resolver record, and only then computes and returns the counterfactual SIPA address. A gateway can withhold a response and observe resolution traffic, but it cannot make an invalid proof or an address for different registered keys pass the callback.

The wallet rejects a zero result and resolves a fresh address for each deposit rather than caching a previously published address. The live self-deposit path can also derive against the resolver public key locally and submit a recursive resolution proof through ClaimFPC's `broadcast_sipa_with_proof`; that path ultimately publishes the same kind of `SIPANote` and does not weaken the Registry proof rules used by external CCIP-Read clients.

At boot, `setupSipaDiscovery` reads resolver records from the Registry, chooses the record whose Pool and fee store match the live manifest, registers that resolver's L2 address as a PXE sender, and registers the generation-correct `SIPABroadcaster` instance and artifact. A stale resolver record from an older deployment must not be selected merely because it still exists on chain.

## `SIPABroadcaster` is notification-only

`SIPABroadcaster.broadcast_sipa` creates a private note for the recipient and emits the discovery log. In the current wallet artifact the note carries `shared_secret_salt` and `resweepable`; those values let the recipient derive the same recipient commitment, recovery key, and counterfactual L1 address offline.

The broadcaster does not hold, transfer, approve, sweep, or bridge ERC-20s. A successful broadcast therefore does not mean the deposit is funded or bridged. Conversely, funding can arrive before the recipient's PXE discovers the note; the funds remain on the counterfactual L1 address until a processor sweeps them or the recovery path moves them out.

## Deposit phase machine

The canonical successful progression is:

```text
resolved → funding → funded → broadcast → sweeping → pendingClaim → claimed
```

The persisted phase meanings are exact:

| Phase | Meaning | Transition evidence |
| --- | --- | --- |
| `resolved` | This device resolved the name to a SIPA address. Self-initiated deposits only; the record remains hidden until an observable transfer starts. | A non-zero address returned by resolution. |
| `funding` | The sender's L1 ERC-20 transfer was broadcast and is awaiting its receipt. Self-initiated deposits only. | The connected wallet returned a funding transaction hash. |
| `funded` | The sender's L1 transfer receipt succeeded. Self-initiated deposits only. | Successful L1 receipt. |
| `broadcast` | The recipient's PXE discovered the resolver/self-broadcast `SIPANote`. This is the first record for a normal third-party deposit. | Decoded private note from the registered broadcaster and sender. |
| `sweeping` | The SIPA has a positive balance above the current flat fee and no matching completed sweep has been claimed yet. A hosted or self-selected processor can deploy and/or sweep it. | L1 balance and fee read show `balance > fee`. |
| `pendingClaim` | A `Sweep(index, netAmount)` and matching Portal `Deposit` event were found, but the resulting L1→L2 message is not settled yet. | Sweep log, inbox index, message key, and an unready settlement read. |
| `claimed` | `store_deposit` succeeded in the recipient's PXE and the net amount is balance-visible. This is terminal. | Successful utility simulation for the settled inbox index, or reconciliation showing that deposit already stored. |
| `failed` | The deposit ended before it became sweep/claim-recoverable, currently used for a reverted self-initiated funding transaction. This is terminal. | Definitive funding receipt failure. Transient discovery, RPC, settlement, or claim errors are retried instead. |
| `recoverable` | Tokens remain at the SIPA but the normal sweep cannot proceed, notably because the balance is at or below the flat fee floor. `recoverERC20` is the exit. | Positive L1 balance with `balance <= fee`, or another condition that requires the recovery rail. |
| `recovered` | `recoverERC20` confirmed and moved the SIPA's entire token balance to the selected L1 target. This is terminal. | Successful L1 recovery receipt. |

The phase list is ordered, but not every record visits every phase. Third-party records start at `broadcast`; self-initiated receipt and discovery callbacks can race, so monotonic store guards prevent a late `funded` update from dragging a record backward after `sweeping`, `pendingClaim`, or `claimed`. A processor may also sweep before the recipient's next sync, collapsing `broadcast` and `sweeping` into immediate `pendingClaim` or `claimed` observation.

`claimed` is retained as the UI/store phase name, but it is not an L2 claim transaction. The explicit relayer claim was removed. `TokenService.claimSweptDeposit` runs the utility `store_deposit` simulation locally—no transaction, gas, or proving—and `balance_of` includes the stored deposit. The token contract absorbs and nullifies that deposit only when a later transfer or withdrawal needs it. This is the lazy-claim/lazy-spend model.

## Sweep economics and recovery

The SIPA's configured `DepositFeeStore` supplies a flat fee in raw token units at sweep time. `Pool.tippedDeposit` requires the gross balance to be strictly greater than that fee, forwards `gross - fee` to the Portal, and pays the fee to the processor; any configured subsidy is separate. UI and records therefore use the gross amount before a sweep is known and the net amount once the `Sweep` event is available.

If the balance is equal to or below the fee, the Pool rejects the sweep and the wallet marks the record `recoverable` instead of retrying forever. Recovery is also the escape hatch for another unsweepable condition, such as a deposit that cannot pass the deployed transaction cap. The recipient derives the SIPA recovery private key from its stealth private scalar plus the note secret, verifies that it maps to the SIPA's committed recovery address, and signs the EIP-191 digest over `(SIPA address, chain id, target, token, nonce)`. The SIPA checks the signer, consumes the nonce once, and transfers its entire token balance to `target`. Any EOA may submit that signed `recoverERC20` call; the submitter only pays gas and cannot redirect the signed target.

## Permissionless processing and self-sweep

Oxide's hosted processor is the normal production path, but it is not a custody or liveness authority. `SIPA.sweep` and Pool deposit processing are permissionless. If hosted processing is delayed, the recipient can use [`buildSipaSweepCall`](../../packages/sdk/src/services/sipaClaim.ts) and an external L1 wallet to process the same address:

- If the SIPA is still counterfactual, the call uses Multicall3 to deploy it and sweep it atomically.
- If code already exists at the SIPA, the call invokes `sweep` directly.
- The caller supplies its own L1 address as the processor/relayer recipient and pays the transaction gas.
- Success still produces the same SIPA `Sweep` and Portal `Deposit` events, so the ordinary sync path advances through `pendingClaim` and `claimed`.

The current `resweepable` address variant supports later top-ups. A reused SIPA is not broadcast again; the wallet keeps scanning known addresses, deduplicates by inbox index, and stores each later sweep independently. Fresh resolution remains the product default because address reuse creates avoidable L1 linkability.

## Discovery and retry edge cases

`syncSipaDeposits` pages notes, derives each address offline, scans bounded L1 ranges for `Sweep` events, matches the Portal `Deposit` by inbox index, waits for settlement, and stores the deposit. Its cursor retains a reorg overlap and does not advance beyond the oldest unresolved sweep; claimed inbox indexes make overlap reads idempotent. Active `sweeping` and `pendingClaim` records stay on a fast lane while settled or old inactive records move to a slower scan cadence. One bad note, RPC response, or not-yet-indexed event is isolated and retried rather than terminalizing unrelated deposits.

A SIPA address and its note secret are recovery-critical. Publishing/funding an address before the recipient has durably received the note creates a liveness dependency on recovering that note or re-deriving the secret. Operators should treat broadcaster/PXE registration failures as urgent discovery failures, not evidence that the ERC-20 moved elsewhere.

## Portal caps and launch configuration

At the inspected Oxide revision, `Caps.sol` implements a refillable token bucket in raw token units. `RATE` and `GLOBAL_LIMIT` are immutable. The bucket starts with `$cachedAvailable = GLOBAL_LIMIT`; `getCurrentAvailable()` returns `min(cachedAvailable + elapsedSeconds × RATE, GLOBAL_LIMIT)`. A deposit calls `_markUsage(amount)`, which first enforces the generated per-transaction `TX_AMOUNT_CAP`, then requires enough current bucket capacity, stamps the update time, and subtracts the amount. Normal withdrawals and the post-freeze refund functions enforce the per-transaction cap separately and do not consume this deposit bucket at that revision.

`DeployOxide.s.sol` reads `OXIDE_RATE` and `OXIDE_GLOBAL_LIMIT`; its code defaults are `0` and `10^27` raw units. Those defaults are development/deployment fallbacks, not a dollar-denominated launch policy. The effective economic limits depend on the deployed token's decimals, chosen constructor inputs, generated `TX_AMOUNT_CAP`, and current bucket state. This document deliberately does not state a dollar cap.

For each launch or redeploy, operators must set and review the rate and global limit in deployment configuration, record the intended raw-unit values and token decimals, and verify the live deployment rather than copying a value from documentation. At minimum:

1. Confirm the manifest's token, Portal, Pool, fee store, subsidy manager, Registry, and broadcaster addresses all belong to the same deployment and rollup version.
2. Read the deployed Portal's `RATE()`, `GLOBAL_LIMIT()`, `getCurrentAvailable()`, `$cachedAvailable()`, and `$lastUpdatedTime()` at a recorded block and compare them with the approved deployment inputs.
3. Verify the deployed bytecode/source metadata contains the intended generated `TX_AMOUNT_CAP`; it is a compile-time constant and has no independent public getter in `Caps.sol`.
4. Exercise boundary behavior in the launch environment with raw token amounts around the intended per-transaction and bucket limits, including refill behavior when `RATE` is non-zero.
5. Verify the DepositFeeStore's live flat fee separately. A fee and a cap are independent controls, and both affect whether a funded SIPA can sweep.

## Trust summary

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| Resolver gateway | Availability and privacy of resolution traffic; producing a proof promptly. | Choosing an arbitrary accepted address—the Registry verifies the proof and record bindings on chain. |
| `SIPABroadcaster` and resolver L2 account | Delivering the recipient's private discovery note. | Custody or movement of the ERC-20. |
| Hosted processor | Convenient, timely sweep submission. | Exclusive finalization rights; any processor can sweep. |
| L1 Registry/SIPA/Pool/Portal | Address commitment, recovery authorization, fee/cap enforcement, escrow, and L1→L2 message creation. | Recipient-side note availability. |
| Recipient wallet/PXE | Keeping the stealth key and note secret, discovering events, storing the settled deposit, and later spending it. | L1 processing exclusivity. |

For the reverse rail, see [Withdrawals](./withdrawals.md).
