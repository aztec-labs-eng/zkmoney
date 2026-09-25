---
title: SIPA Deposits
---

# SIPA deposits

SIPA is the live L1→L2 deposit flow. A sender resolves a fresh counterfactual L1 address, transfers the supported ERC-20 to it, and a permissionless relayer deploys and sweeps that address into the Oxide Portal. The recipient discovers a private L2 notification, records the settled deposit locally, and consumes it in a later transfer or withdrawal.

The behavior below was verified against the current wallet implementation, including [`SIPADepositStore`](../../packages/front-core/src/core/services/deposits/SIPADepositStore.ts), [`syncSipaDeposits`](../../packages/front-core/src/oxide/sipaClaims.ts), the [SIPA claim and self-sweep builders](../../packages/sdk/src/services/sipaClaim.ts), [CCIP-Read resolution](../../packages/sdk/src/services/sipaResolve.ts), and the [`recoverERC20` implementation](../../packages/front-core/src/oxide/sipaRecovery.ts).

## Oxide source revision

The repository commits `vendor/oxide` as gitlink [`edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9`](https://github.com/aztec-labs-eng/oxide/tree/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9). All Oxide contract behavior in this document was checked against that pin, including [`Resolver.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/periphery/Resolver.sol), [`SIPAFactory.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/periphery/SIPAFactory.sol), [`SIPABase.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/periphery/SIPABase.sol), [`DepositSubsidy.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/periphery/DepositSubsidy.sol), [`OxidePortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/core/OxidePortal.sol), [`Caps.sol`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/l1-contracts/src/core/Caps.sol), and the L2 [`OxideToken`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/noir-projects/oxide_token_contract/src/main.nr) and [`Broadcaster`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/noir-projects/broadcaster_contract/src/main.nr) contracts. The pin's [`engineering-design-docs/relayer.md`](https://github.com/aztec-labs-eng/oxide/blob/edf0c71d543a2cd989b4a4f9dbc61a06d2e4b4c9/engineering-design-docs/relayer.md) describes the L1-operation broadcast and relayer model. Where the wallet's composition goes beyond oxide's design documents—for example the subscription-gated self-broadcast path—this document follows the verified code in this repository.

## End-to-end flow

```text
resolve name → counterfactual SIPA address
             → fund address on L1
             → publish the SIPA event + sweep operations on L2
             → relayer deploys + sweeps the SIPA into the Portal on L1
             → wait for the L1→L2 message to settle
             → store_deposit simulation in the recipient PXE
             → balance visible; deposit consumed lazily by a later spend
```

Three parts have different roles in that sequence:

- The Resolver's proof check establishes which counterfactual address belongs to the recipient and the selected deployment.
- The token's private `SIPA` event tells the recipient which address to watch, and the L2 `Broadcaster` hands relayers the L1 sweep operation; neither moves the ERC-20.
- The L1 SIPA and Portal move the token and enqueue the L1→L2 message. Until that sweep succeeds, the token remains at the L1 SIPA address.

## Resolution and proof verification

For the CCIP-Read path, the sender calls the L1 `Resolver`'s ENSIP-10 `resolve` (the manifest's `sipaResolver`). The Resolver looks up the name's owner in `NameRegistry`, loads the user and resolver-operator records from `AccountMetadataRegistry`, checks that the operator's portal serves the user's rollup version, and reverts with the standard EIP-3668 `OffchainLookup` carrying the operator's URL. Viem performs the HTTP lookup and calls `resolveWithProof(response, extraData)` automatically.

The contract does not trust the gateway response. `Resolver.resolveWithProof` decodes a proof and public inputs, calls the configured verifier on chain, checks that the proof's day is within the boundary-grace window, binds the proven user public key and L2 address to the user record, binds the proven resolver public key to the resolver-operator record, and only then predicts the counterfactual SIPA address from the deposit implementation `SIPAFactory.implementationFor(operator portal, Deposit)` serves, requiring it to equal the address the gateway returned. A gateway can withhold a response and observe resolution traffic, but it cannot make the callback accept an invalid proof or an address derived from different registered keys.

The wallet rejects a zero result and resolves a fresh address for each deposit rather than caching a previously published address. The self-deposit path can also derive against the resolver public key locally (`SipaSelfResolver`) and publish the SIPA itself in one ClaimFPC-sponsored, subscription-gated L2 transaction. It publishes the same `SIPA` event and sweep operations as the resolver; the Resolver's proof rules for external CCIP-Read clients do not change.

At boot, `setupSipaDiscovery` reads resolver-operator records from `AccountMetadataRegistry`, chooses the record whose portal (and resolver gateway URL, when the manifest names one) matches the live manifest, registers that resolver's L2 address, plus the sponsoring ClaimFPC when given, as PXE senders, and registers the generation-correct `Broadcaster` instance and artifact so the wallet can broadcast its own SIPAs. It must not select a stale resolver record from an older deployment only because that record still exists on chain.

## Publishing a SIPA

A SIPA is published in one L2 transaction. `OxideToken.notify_sipa_recipient` delivers a private `SIPA` event `{ shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo }` to the recipient, and for each funding token the L2 `Broadcaster` publishes one L1 operation in the smallest `broadcast_l1_operation_*` tier that fits: a Multicall3 deploy-and-sweep of the SIPA, routed through `DepositSubsidy.sweepForSubsidy` when the manifest names a `depositSubsidy`, with a `Balance` condition so relayers execute it once the SIPA holds that token. The resolver service sends this transaction from its own L2 account; a self-deposit sends it through ClaimFPC. The event lets the recipient derive the same recipient commitment, recovery credentials, and counterfactual L1 address offline, and its intent hash tells a deposit SIPA from a registration one.

Neither contract holds, transfers, approves, sweeps, or bridges ERC-20s. A successful broadcast therefore does not mean the deposit is funded or bridged. Conversely, funding can arrive before the recipient's PXE discovers the event; the funds remain on the counterfactual L1 address until a relayer sweeps them or the recovery path moves them out.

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
| `broadcast` | The recipient's PXE discovered the `SIPA` event the resolver or a self-broadcast sent. This is the first record for a normal third-party deposit. | Decoded private `SIPA` event on the token from a registered sender. |
| `sweeping` | The SIPA has a positive balance above the current deposit floor and no matching completed sweep has been claimed yet. Any relayer, or the recipient, can deploy and/or sweep it. | L1 balance, fee and cut reads show `balance > depositFee + FPC_FUNDING_CUT`. |
| `pendingClaim` | A `Sweep(index, netAmount)` and matching Portal `Deposit` event were found, but the resulting L1→L2 message is not settled yet. | Sweep log, inbox index, message key, and an unready settlement read. |
| `claimed` | `store_deposit` succeeded in the recipient's PXE and the net amount is balance-visible. This is terminal unless an explicit reorg demotion returns it to `pendingClaim` for another claim attempt. | Successful utility simulation for the settled inbox index, or reconciliation showing that deposit already stored. |
| `failed` | The deposit ended before it became sweep/claim-recoverable, currently used for a reverted self-initiated funding transaction. This is terminal. | Definitive funding receipt failure. Transient discovery, RPC, settlement, or claim errors are retried instead. |
| `recoverable` | Tokens remain at the SIPA but the normal sweep cannot proceed, notably because the balance is at or below the deposit floor. `recoverERC20` is the exit. | Positive L1 balance with `balance <= depositFee + FPC_FUNDING_CUT`, or another condition that requires recovery. |
| `recovered` | `recoverERC20` confirmed and moved the SIPA's entire token balance to the selected L1 target. This is terminal. | Successful L1 recovery receipt. |

The phases are ordered, but a record may skip some phases. Third-party records start at `broadcast`. Self-initiated receipt and discovery callbacks can race. The two funding receipt handlers write `funded` only while the current phase is `resolved` or `funding`; they ignore a late receipt after sync advances the record. A relayer may also sweep before the recipient's next sync, so the recipient may first observe `pendingClaim` or `claimed`.

`claimed` is retained as the UI/store phase name, but it is not an L2 claim transaction. There is no relayer-submitted claim. `TokenService.claimSweptDeposit` runs the utility `store_deposit` simulation locally—no transaction, gas, or proving—and `balance_of` includes the stored deposit. The token contract consumes and nullifies that deposit only when a later transfer or withdrawal needs it. This is the lazy-claim/lazy-spend model.

## Sweep economics and recovery

The SIPA's intent implementation pins a flat `depositFee()` in raw token units, so the deposit and registration families price their sweeps apart — the registration one registers a name on the way through and charges more. At the committed Oxide pin, a sweep pays that fee to the `relayer` it names and deposits the rest straight into `OxidePortal.deposit`; a `DepositSubsidy` subsidy is paid to the relayer from the subsidy contract's own balance and never touches the deposit. The Portal then skims its own `FPC_FUNDING_CUT` immutable (zero on sandbox) and requires what it was deposited to exceed it, so the sweep floor is `depositFee + FPC_FUNDING_CUT` and the amount credited on L2 is `gross - depositFee - FPC_FUNDING_CUT`. That credited figure is what the `Sweep` event carries. UI and records therefore use the gross amount before a sweep is known and the credited amount once the `Sweep` event is available, and a deposit's record persists the whole fee (`fee`) with the portal's part alongside (`fpcFundingCut`), so the credit reconstructs from the record alone. `quotedDepositFee(relayerFee, fpcFundingCut)` in `@obsidion/core/constants` is the one place the payer-facing quote sums them.

If the balance is equal to or below that floor, the sweep reverts and the wallet marks the record `recoverable` instead of retrying forever. Recovery also handles other unsweepable conditions, such as a deposit that cannot pass the deployed transaction cap. At the pin a SIPA commits to a recovery commitment derived from the shared secret salt and the recipient's L1 recovery account, and `recoverERC20(sharedSecretSalt, account, signature, target, token, nonce)` requires that derivation to match and an ERC-1271 signature from the account over `keccak256(abi.encode(SIPA, chainId, target, token, nonce))`. A SIPA of a `legacy-eoa` deployment (the manifest's `sipaRecoveryProtocol`) commits to a recovery address instead: the recipient derives its private key from the stealth private scalar plus the shared secret salt and signs the EIP-191 form of the same digest. Either way the SIPA consumes the nonce once and transfers its entire token balance to `target`, and an undeployed SIPA is deployed and recovered in one call. Anyone may submit the signed call; the submitter only pays gas and cannot redirect the signed target.

## Permissionless processing and self-sweep

Oxide's relayers normally execute the broadcast sweep, but they are not required. The SIPA's `sweep` and `DepositSubsidy.sweepForSubsidy` are permissionless. If relaying is delayed, the recipient can use [`buildSipaSweepCall`](../../packages/sdk/src/services/sipaClaim.ts) and an external L1 wallet to process the same address:

- If the SIPA is still counterfactual, the call uses Multicall3 to deploy it and sweep it atomically.
- If code already exists at the SIPA, the call invokes `sweep` directly.
- The caller names its own L1 address as the sweep's `relayer`, so the deposit fee returns to it, and pays the transaction gas.
- Success still produces the same SIPA `Sweep` and Portal `Deposit` events, so the ordinary sync path advances through `pendingClaim` and `claimed`.

The current `resweepable` setting supports later top-ups. A reused SIPA is not broadcast again; the wallet keeps scanning known addresses, deduplicates by inbox index, and stores each later sweep independently. Fresh resolution remains the default because reusing an address makes its L1 transfers easier to link.

## Discovery and retry edge cases

`syncSipaDeposits` reads the recipient's `SIPA` events off the token, derives each address offline, scans bounded L1 ranges for `Sweep` events, matches the Portal `Deposit` by inbox index, waits for settlement, and stores the deposit. Its cursor keeps a reorg overlap and does not advance beyond the oldest unresolved sweep; claimed inbox indexes make overlap reads idempotent. The wallet scans active `sweeping` and `pendingClaim` records often and scans settled or old inactive records less often. An error for one SIPA, RPC response, or not-yet-indexed log is retried without affecting unrelated deposits.

The SIPA address and shared secret salt are required for recovery. A self-initiated SIPA's record holds both from derivation; a third-party deposit is known only through its `SIPA` event. A resolver, broadcast, or PXE sender-registration failure means the recipient cannot discover the deposit; it does not mean the ERC-20 moved elsewhere.

## Portal caps and launch configuration

At the committed Oxide pin, `Caps.sol` implements a refillable token bucket in raw token units. `RATE` and `GLOBAL_LIMIT` are immutable. The bucket starts with `$cachedAvailable = GLOBAL_LIMIT`; `getCurrentAvailable()` returns `min(cachedAvailable + elapsedSeconds × RATE, GLOBAL_LIMIT)`. A deposit calls `_markUsage` with the credited amount, which first enforces the generated per-transaction `TX_AMOUNT_CAP`, then requires enough current bucket capacity, records the update time, and subtracts the amount. Normal withdrawals and the post-freeze refund functions enforce the per-transaction cap separately and do not reduce this deposit bucket at that revision.

`DeployOxide.s.sol` reads `OXIDE_RATE` and `OXIDE_GLOBAL_LIMIT`; its code defaults are `50_000e18 / 86_400` raw units per second and `50_000e18` raw units. Those defaults are deployment fallbacks, not a dollar-denominated launch policy. The live limits depend on the deployed token's decimals, chosen constructor inputs, generated `TX_AMOUNT_CAP`, and current bucket state. This document does not state a dollar cap.

`readPortalCapacity` in `@obsidion/sdk` reads `RATE()`, `GLOBAL_LIMIT()`, `getCurrentAvailable()`, the Portal's `UNDERLYING` and the token's decimals at one L1 block, and refuses an RPC on another chain. `@obsidion/front-core` provides one shared store for each capacity bucket (chain, Portal and settlement token) and a pure eligibility check. The web-wallet screens that use them are separate work. With the default policy, the store refreshes every 15 seconds while a subscribed screen is visible and when the page regains focus. A snapshot is stale 30 seconds after its read started. It is stale at once when its block is more than 60 seconds old by the device clock, when the block number has not advanced for 60 seconds, or when the block is older than one already seen. A device clock that runs more than about a minute fast therefore makes every read stale; the stale state reports the block age so that a screen can name the cause. A read that fails or takes more than 20 seconds is `unavailable`, never zero capacity. These timings are proposed product defaults, not protocol rules. `evaluateCapacityEligibility` compares a route's net credit, in settlement-token base units, with a fresh snapshot. A fit reserves no capacity. `SOURCE_OPERATION_CAP` in `@obsidion/sdk` carries the vendored `TX_AMOUNT_CAP` with status `unverified`, because the deployed Portal has no getter for it; the amount checks above use the same vendored constant. Two supported Oxide interfaces are missing: a published per-deployment `TX_AMOUNT_CAP`, and a refill-time calculation. Until they land, the wallet cannot confirm the deployed cap and no refill time is available.

For each launch or redeploy, operators must set and review the rate and global limit in deployment configuration, record the intended raw-unit values and token decimals, and verify the live deployment. Do not copy these values from documentation. At minimum:

1. Confirm the manifest's token, Portal, `depositSubsidy`, `registry`, `sipaResolver`, SIPAFactory, and `l2Broadcaster` addresses all belong to the same deployment and rollup version, and that `SIPAFactory.implementationFor(portal, …)` serves the deposit and registration implementations.
2. Read the deployed Portal's `RATE()`, `GLOBAL_LIMIT()`, `getCurrentAvailable()`, `$cachedAvailable()`, and `$lastUpdatedTime()` at a recorded block and compare them with the approved deployment inputs.
3. Verify the deployed bytecode/source metadata contains the intended generated `TX_AMOUNT_CAP`; it is a compile-time constant and has no independent public getter in `Caps.sol`.
4. Test raw token amounts around the intended per-transaction and bucket limits in the launch environment, including refill behavior when `RATE` is non-zero.
5. Verify each blessed implementation's live `depositFee()` separately, deposit and registration alike. A fee and a cap are independent controls, and both affect whether a funded SIPA can sweep.

## Trust summary

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| Resolver gateway | Availability and privacy of resolution traffic; producing a proof promptly. | Choosing an arbitrary accepted address—the Resolver verifies the proof and record bindings on chain. |
| `notify_sipa_recipient`, `Broadcaster`, and resolver L2 account | Delivering the recipient's private `SIPA` event and publishing the sweep operations. | Custody or movement of the ERC-20. |
| Relayers | Convenient, timely sweep submission. | Exclusive sweep rights; anyone can sweep. |
| L1 Resolver/SIPA/Portal | Address commitment, recovery authorization, fee/cap enforcement, escrow, and L1→L2 message creation. | Recipient-side event availability. |
| Recipient wallet/PXE | Keeping the stealth key and shared secret salt, discovering events, storing the settled deposit, and later spending it. | L1 processing exclusivity. |

For the L2→L1 flow, see [Withdrawals](./withdrawals.md).
