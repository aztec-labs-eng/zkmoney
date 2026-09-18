---
title: SIPA Deposits
---

# SIPA deposits

SIPA is the live L1→L2 deposit flow. A sender resolves a fresh counterfactual L1 address, transfers the supported ERC-20 to it, and a permissionless processor deploys and sweeps that address through the Oxide Pool and Portal. The recipient discovers a private L2 notification, records the settled deposit locally, and consumes it in a later transfer or withdrawal.

The behavior below was verified against the current wallet implementation, including [`SIPADepositStore`](../../packages/front-core/src/core/services/deposits/SIPADepositStore.ts), [`syncSipaDeposits`](../../packages/front-core/src/oxide/sipaClaims.ts), the [SIPA claim and self-sweep builders](../../packages/sdk/src/services/sipaClaim.ts), [CCIP-Read resolution](../../packages/sdk/src/services/sipaResolve.ts), and the [`recoverERC20` implementation](../../packages/front-core/src/oxide/sipaRecovery.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink [`5e839cdbfedb7cba359c20efa0324d52ab3af184`](https://github.com/aztec-labs-eng/oxide/tree/5e839cdbfedb7cba359c20efa0324d52ab3af184). All Oxide contract behavior in this document was checked against that pin, including [`AccountRegistry.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/AccountRegistry.sol), [`SIPA.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/SIPA.sol), [`Pool.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/periphery/Pool.sol), [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/core/OxidePortal.sol), and [`Caps.sol`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/l1-contracts/src/core/Caps.sol). The pin also contains [`engineering-design-docs/sipa.md`](https://github.com/aztec-labs-eng/oxide/blob/5e839cdbfedb7cba359c20efa0324d52ab3af184/engineering-design-docs/sipa.md). It does not contain `engineering-design-docs/tipped_withdrawal.md`, so [`tipped_withdrawal.md`](https://github.com/aztec-labs-eng/oxide/blob/a1294664791d86a3b5b3e9a9da30e4140908cbfd/engineering-design-docs/tipped_withdrawal.md) was read from the separate working checkout at revision [`a1294664791d86a3b5b3e9a9da30e4140908cbfd`](https://github.com/aztec-labs-eng/oxide/tree/a1294664791d86a3b5b3e9a9da30e4140908cbfd). Neither revision is an ancestor of the other. Revision `a1294664791d86a3b5b3e9a9da30e4140908cbfd` is used only for `tipped_withdrawal.md` design context, not contract behavior. Where the wallet differs from those design documents—for example `SIPANote { shared_secret_salt, resweepable }` and the subscription-gated self-broadcast path—this document follows the verified code in this repository.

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

Three parts have different roles in that sequence:

- The Registry resolution proves which counterfactual address belongs to the recipient and the selected deployment.
- `SIPABroadcaster` tells the recipient which address to watch; it never moves the ERC-20.
- The L1 SIPA, Pool, and Portal move the token and enqueue the L1→L2 message. Until that sweep succeeds, the token remains at the L1 SIPA address.

## Resolution and proof verification

For the CCIP-Read path, the sender calls the L1 Registry's ENSIP-10 `resolve`. The Registry loads the user and resolver records, selects the resolver URL, and reverts with the standard EIP-3668 `OffchainLookup`. Viem performs the HTTP lookup and calls `resolveWithProof(response, extraData)` automatically.

The contract does not trust the gateway response. `Registry.resolveWithProof` decodes a proof and public inputs, calls the configured verifier on chain, checks that the proof's day is within the boundary-grace window, binds the proven user public key and L2 address to the Registry's user record, binds the proven resolver public key to the resolver record, and only then computes and returns the counterfactual SIPA address. A gateway can withhold a response and observe resolution traffic, but it cannot make the callback accept an invalid proof or an address derived from different registered keys.

The wallet rejects a zero result and resolves a fresh address for each deposit rather than caching a previously published address. The self-deposit path can also derive against the resolver public key locally and publish through the ClaimFPC-sponsored, subscription-gated `SIPABroadcaster.broadcast_sipa` call. It publishes the same kind of `SIPANote`; the Registry proof rules for external CCIP-Read clients do not change.

At boot, `setupSipaDiscovery` reads resolver records from the Registry, chooses the record whose Pool and fee store match the live manifest, registers that resolver's L2 address as a PXE sender, and registers the generation-correct `SIPABroadcaster` instance and artifact. It must not select a stale resolver record from an older deployment only because that record still exists on chain.

## `SIPABroadcaster` is notification-only

`SIPABroadcaster.broadcast_sipa` creates a private note for the recipient and emits the discovery log. In the current wallet artifact the note carries `shared_secret_salt` and `resweepable`; those values let the recipient derive the same recipient commitment, recovery key, and counterfactual L1 address offline.

The broadcaster does not hold, transfer, approve, sweep, or bridge ERC-20s. A successful broadcast therefore does not mean the deposit is funded or bridged. Conversely, funding can arrive before the recipient's PXE discovers the note; the funds remain on the counterfactual L1 address until a processor sweeps them or the recovery path moves them out.

## Deposit phase machine

The normal successful order is:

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
| `sweeping` | The SIPA has a positive balance above the current deposit floor and no matching completed sweep has been claimed yet. A hosted or self-selected processor can deploy and/or sweep it. | L1 balance, fee and cut reads show `balance > depositFee + FPC_FUNDING_CUT`. |
| `pendingClaim` | A `Sweep(index, netAmount)` and matching Portal `Deposit` event were found, but the resulting L1→L2 message is not settled yet. | Sweep log, inbox index, message key, and an unready settlement read. |
| `claimed` | `store_deposit` succeeded in the recipient's PXE and the net amount is balance-visible. This is terminal unless an explicit reorg demotion returns it to `pendingClaim` for another claim attempt. | Successful utility simulation for the settled inbox index, or reconciliation showing that deposit already stored. |
| `failed` | The deposit ended before it became sweep/claim-recoverable, currently used for a reverted self-initiated funding transaction. This is terminal. | Definitive funding receipt failure. Transient discovery, RPC, settlement, or claim errors are retried instead. |
| `recoverable` | Tokens remain at the SIPA but the normal sweep cannot proceed, notably because the balance is at or below the deposit floor. `recoverERC20` is the exit. | Positive L1 balance with `balance <= depositFee + FPC_FUNDING_CUT`, or another condition that requires recovery. |
| `recovered` | `recoverERC20` confirmed and moved the SIPA's entire token balance to the selected L1 target. This is terminal. | Successful L1 recovery receipt. |

The phases are ordered, but a record may skip some phases. Third-party records start at `broadcast`. Self-initiated receipt and discovery callbacks can race. The two funding receipt handlers write `funded` only while the current phase is `resolved` or `funding`; they ignore a late receipt after sync advances the record. A processor may also sweep before the recipient's next sync, so the recipient may first observe `pendingClaim` or `claimed`.

`claimed` is retained as the UI/store phase name, but it is not an L2 claim transaction. The explicit relayer claim was removed. `TokenService.claimSweptDeposit` runs the utility `store_deposit` simulation locally—no transaction, gas, or proving—and `balance_of` includes the stored deposit. The token contract consumes and nullifies that deposit only when a later transfer or withdrawal needs it. This is the lazy-claim/lazy-spend model.

## Sweep economics and recovery

The SIPA's intent implementation pins a flat `depositFee()` in raw token units, so the deposit and registration families price their sweeps apart — the registration one registers a name on the way through and charges more. At the committed Oxide pin, the SIPA passes its own fee to `Pool.relayedDeposit`, which forwards `gross - fee` to the Portal and pays the fee to the processor; any configured subsidy is separate. The Portal then skims its own `FPC_FUNDING_CUT` immutable (zero on sandbox, 0.25 DAI on the funded tiers) and requires what it was forwarded to exceed it, so the sweep floor is `depositFee + FPC_FUNDING_CUT` and the amount credited on L2 is `gross - depositFee - FPC_FUNDING_CUT`. That credited figure is what the `Sweep` event carries. UI and records therefore use the gross amount before a sweep is known and the credited amount once the `Sweep` event is available, and a deposit's record persists the whole fee (`fee`) with the portal's part alongside (`fpcFundingCut`), so the credit reconstructs from the record alone. `quotedDepositFee(relayerFee, fpcFundingCut)` in `@obsidion/core/constants` is the one place the payer-facing quote sums them.

If the balance is equal to or below that floor, the sweep reverts and the wallet marks the record `recoverable` instead of retrying forever. Recovery also handles other unsweepable conditions, such as a deposit that cannot pass the deployed transaction cap. The recipient derives the SIPA recovery private key from its stealth private scalar plus the note secret, verifies that it maps to the SIPA's committed recovery address, and signs the EIP-191 digest over `(SIPA address, chain id, target, token, nonce)`. The SIPA checks the signer, consumes the nonce once, and transfers its entire token balance to `target`. Any EOA may submit that signed `recoverERC20` call; the submitter only pays gas and cannot redirect the signed target.

### Mirrored exception: `deriveRecoveryCommitment`

A SIPA's address commits to a recovery *commitment* rather than a recovery address, and the wallet must derive that commitment offline to rebuild a counterfactual SIPA's constructor arguments. Oxide owns the derivation in `resolver-lib/src/resolution.ts`, but that module sits beside `libsecp256k1.ts`, which loads a native secp256k1 addon through `createRequire` at import scope. Metro bundles this code path for the mobile app, so importing the upstream function pulls in a native addon that React Native cannot resolve.

[`deriveRecoveryCommitment`](../../packages/sdk/src/services/sipaIntents.ts) is therefore a mirror of the upstream implementation, kept under the repository's copy-exception bar:

- **Drift test** — [`sipaRecoveryCommitmentParity.test.ts`](../../packages/sdk/test/oxide/sipaRecoveryCommitmentParity.test.ts) imports Oxide's own implementation under Node and fails if the two disagree on any vector.
- **Upstream ask** — move `deriveRecoveryCommitment` into `@oxide/oxide-lib`, which carries no secp256k1 dependency, and export it from a subpath the mobile bundler can follow. Not yet filed against Oxide.
- **Removal condition** — whoever lands that upstream move deletes the mirror and its parity test, and imports the function directly.

## Permissionless processing and self-sweep

Oxide's hosted processor normally handles production deposits, but it is not required. `SIPA.sweep` and Pool deposit processing are permissionless. If hosted processing is delayed, the recipient can use [`buildSipaSweepCall`](../../packages/sdk/src/services/sipaClaim.ts) and an external L1 wallet to process the same address:

- If the SIPA is still counterfactual, the call uses Multicall3 to deploy it and sweep it atomically.
- If code already exists at the SIPA, the call invokes `sweep` directly.
- The caller supplies its own L1 address as the processor/relayer recipient and pays the transaction gas.
- Success still produces the same SIPA `Sweep` and Portal `Deposit` events, so the ordinary sync path advances through `pendingClaim` and `claimed`.

The current `resweepable` setting supports later top-ups. A reused SIPA is not broadcast again; the wallet keeps scanning known addresses, deduplicates by inbox index, and stores each later sweep independently. Fresh resolution remains the default because reusing an address makes its L1 transfers easier to link.

## Discovery and retry edge cases

`syncSipaDeposits` pages notes, derives each address offline, scans bounded L1 ranges for `Sweep` events, matches the Portal `Deposit` by inbox index, waits for settlement, and stores the deposit. Its cursor keeps a reorg overlap and does not advance beyond the oldest unresolved sweep; claimed inbox indexes make overlap reads idempotent. The wallet scans active `sweeping` and `pendingClaim` records often and scans settled or old inactive records less often. An error for one note, RPC response, or not-yet-indexed event is retried without affecting unrelated deposits.

The SIPA address and note secret are required for recovery. If an address is published or funded before the recipient stores the note, the recipient must recover that note or derive the secret again. A broadcaster or PXE registration failure means the recipient cannot discover the deposit; it does not mean the ERC-20 moved elsewhere.

## Portal caps and launch configuration

At the committed Oxide pin, `Caps.sol` implements a refillable token bucket in raw token units. `RATE` and `GLOBAL_LIMIT` are immutable. The bucket starts with `$cachedAvailable = GLOBAL_LIMIT`; `getCurrentAvailable()` returns `min(cachedAvailable + elapsedSeconds × RATE, GLOBAL_LIMIT)`. A deposit calls `_markUsage(amount)`, which first enforces the generated per-transaction `TX_AMOUNT_CAP`, then requires enough current bucket capacity, records the update time, and subtracts the amount. Normal withdrawals and the post-freeze refund functions enforce the per-transaction cap separately and do not reduce this deposit bucket at that revision.

`DeployOxide.s.sol` reads `OXIDE_RATE` and `OXIDE_GLOBAL_LIMIT`; its code defaults are `0` and `10^27` raw units. Those defaults are deployment fallbacks, not a dollar-denominated launch policy. The live limits depend on the deployed token's decimals, chosen constructor inputs, generated `TX_AMOUNT_CAP`, and current bucket state. This document does not state a dollar cap.

For each launch or redeploy, operators must set and review the rate and global limit in deployment configuration, record the intended raw-unit values and token decimals, and verify the live deployment. Do not copy these values from documentation. At minimum:

1. Confirm the manifest's token, Portal, Pool, subsidy manager, Registry, SIPAFactory, and broadcaster addresses all belong to the same deployment and rollup version.
2. Read the deployed Portal's `RATE()`, `GLOBAL_LIMIT()`, `getCurrentAvailable()`, `$cachedAvailable()`, and `$lastUpdatedTime()` at a recorded block and compare them with the approved deployment inputs.
3. Verify the deployed bytecode/source metadata contains the intended generated `TX_AMOUNT_CAP`; it is a compile-time constant and has no independent public getter in `Caps.sol`.
4. Test raw token amounts around the intended per-transaction and bucket limits in the launch environment, including refill behavior when `RATE` is non-zero.
5. Verify each blessed implementation's live `depositFee()` separately, deposit and registration alike. A fee and a cap are independent controls, and both affect whether a funded SIPA can sweep.

## Trust summary

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| Resolver gateway | Availability and privacy of resolution traffic; producing a proof promptly. | Choosing an arbitrary accepted address—the Registry verifies the proof and record bindings on chain. |
| `SIPABroadcaster` and resolver L2 account | Delivering the recipient's private discovery note. | Custody or movement of the ERC-20. |
| Hosted processor | Convenient, timely sweep submission. | Exclusive finalization rights; any processor can sweep. |
| L1 Registry/SIPA/Pool/Portal | Address commitment, recovery authorization, fee/cap enforcement, escrow, and L1→L2 message creation. | Recipient-side note availability. |
| Recipient wallet/PXE | Keeping the stealth key and note secret, discovering events, storing the settled deposit, and later spending it. | L1 processing exclusivity. |

For the L2→L1 flow, see [Withdrawals](./withdrawals.md).
