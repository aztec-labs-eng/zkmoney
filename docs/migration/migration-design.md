# zk.money v4 → v5 migration design (refund-only)

A self-contained design for migrating zk.money users' funds when Aztec replaces its canonical rollup. It covers the **consecutive** case (v4 → v5); a user who is still on v4 when v6 becomes canonical recovers via `refund.zk.money` (§10). Source references link to the [Oxide repo](https://github.com/aztec-labs-eng/oxide) pinned at commit `d14aeb0`.

## 1. Overview

When Aztec replaces its canonical rollup (v4 → v5), every Oxide user's funds sit in a v4-bound `TEEPortal` that will be frozen. Migration recovers those funds onto a fresh v5-bound portal. The protocol model is explicit ([`oxide.md` Forced Rollup Migration](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/engineering-design-docs/oxide.md#L324)): users withdraw from the old rollup and deposit into the new one.

This design runs that **entirely post-freeze, as refund proofs** — no migration window, no UI-freeze, no normal-withdraw step. Once the v4 portal freezes, the app reloads into v5, regenerates the user's funds as refund proofs, and routes them to the user's own counterfactual v5 deposit address. One mechanism (refunds), one trigger (freeze).

Two properties make it work, both code-verified:
- **Every refund path carries a free-form L1 recipient**, so all recovered funds land at the same v5 deposit address.
- **The freeze snapshot is one-shot and never expires**, so a frozen portal is refundable forever — stragglers and version-skippers recover through the same mechanism, just later.

Scope: **consecutive migration only** (v4 → v5). The app carries at most two Aztec dependency stacks (current + previous).

## 2. Trust & timing model

**The repoint is Aztec's.** The portal binds Aztec's governance Registry (constructor arg `OXIDE_REGISTRY`, [`resolve_aztec_wiring.ts:22`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/scripts/src/deploy/resolve_aztec_wiring.ts#L22), [`DeployPortal.s.sol:83`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/script/DeployPortal.s.sol#L83)), so `getCanonicalRollup()` and the canonical flip are Aztec's. We predict `T` (executable-at) from Aztec's governance proposal + timelock; we don't set it. (Dev/staging environments impersonate governance; only production binds Aztec's real Registry.)

**Freeze is permissionless, post-repoint, one-shot.** Once `getCanonicalRollup() != ROLLUP`, anyone can `freeze()` ([`TEEPortal.sol:467-469`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L467-L469)). Production portals **renounce ownership at deploy** ([`register_enclave.ts:397-402`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/scripts/src/deploy/register_enclave.ts#L397-L402)) — no owner force-freeze; only the permissionless path, only after repoint. Freeze snapshots the last proven checkpoint ([`TEEPortal.sol:471-485`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L471-L485)) and is irreversible; post-freeze, normal `withdraw`/`deposit` revert `FrozenPortal()` ([`:437`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L437), [`:405`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L405)).

**Freeze is the migration trigger.** With no cheap-path drain to wait for, the team freezes at/around repoint and broadcasts the planned freeze time. The only pre-freeze behaviour is **intent capture** (§7) in the ~1h before. Freeze-timing policy — who sends the freeze tx, and exactly when relative to repoint — is an operational/runbook decision, not a protocol one. It is low-stakes: freezing promptly is always safe because refunds never expire, and freeze is permissionless post-repoint anyway, so the only thing timing affects is the ~1h intent-capture window.

## 3. Keystone: free-form recipient → one destination

`recipient` is a free-form public input on every refund path ([`TEEPortal.sol:515,566,604`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L515); public-input layouts at [`:64,69,73`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L64)); the in-flight withdrawal refund instead consumes the recipient baked at burn time ([`oxide.md:624-633`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/engineering-design-docs/oxide.md#L624-L633)). So whatever state a user's v4 funds are in, recovery routes to the user's v5 SIPA (Segregated Incoming Payment Address — a counterfactual create2 L1 deposit address whose recipient hash hides the L2 recipient):

| v4 fund state at freeze | Refund path | Destination |
|---|---|---|
| spendable notes | `frozen_notes_refund` (≤10 notes/proof) | recipient = v5 SIPA |
| deposit absorbed into L2, unspent | `frozen_deposit_refund` (1 deposit/proof) | recipient = v5 SIPA |
| deposit in inbox, not absorbed | `unprocessed_deposit_refund` (1 deposit/proof) | recipient = v5 SIPA |
| withdrawal in-flight at freeze | withdrawal refund (no Noir circuit) | **original L1 recipient** — correct, the user wanted L1 |

The first three are the migration's bread and butter. The fourth completes a pre-existing withdrawal to where the user already pointed it (not the v5 SIPA), and is the one refund path with **no Noir circuit**: by refund time the L2 has already executed the withdrawal — it nullified the source note and emitted an L2→L1 message into the rollup **outbox**, whose root is already published on L1. "Valid + unspent" is therefore already native public L1 machinery (`OUTBOX.consume` plus a per-`withdrawalId` spent flag), so unlike the other three there is no L2-tree membership or nullifier non-membership to reconstruct against the frozen archive. The only freeze-specific check is a plain Solidity merkle proof that the message was in the outbox at/before the freeze checkpoint ([`TEEPortal.sol:682`+](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L682)).

**Why the other three need a circuit:** each must reconstruct, against the frozen archive root, a fact the EVM cannot natively check — inclusion in an L2 tree L1 can't see (note-hash tree, or the L1→L2 message tree), **non-inclusion** in the nullifier tree (the load-bearing "not yet spent/claimed" check), computed from preimages involving user-held secrets, via deep Poseidon merkle paths that are gas-prohibitive in Solidity. The ZK proof collapses all of that into one cheap on-chain `verify` ([`TEEPortal.sol:529`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L529), [`:573`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L573), [`:612`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L612)).

**Refund proofs can't be replayed across rollups.** The portal forces `chainId`, its immutable `ROLLUP_VERSION`, its set-once L2 token address, and the frozen archive root into the verifier's public inputs ([`TEEPortal.sol:509-511`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L509-L511)) — the prover cannot supply them — and the TEE co-signs the same vector ([`:525-527`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L525-L527)). A proof is accepted only if its chain / version / token equal this portal's, so it can't be replayed against another rollup, token, or chain. These values are pinned 1:1 at construction (`ROLLUP_VERSION` immutable, [`:88-116`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L88-L116),[`:265-272`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L265-L272); L2 token set once via `initialize`, [`:382-387`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L382-L387)) — one portal binds exactly one rollup version and one L2 token; a new rollup means new portals, not a re-point.

## 4. Destination: self-derived v5 SIPA

The master secret and its key derivation are rollup-independent (`deriveKeys(secret)`, [`spend_metadata.ts:22-36`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/oxide-client/src/spend_metadata.ts#L22-L36)). The v5 L2 address differs from v4 — the L2 token is deployed fresh per rollup and the v5 account-contract class differs across the protocol upgrade — but it is **counterfactually derivable offline** from the master secret + the v5 account artifact, with no deployment.

The user self-derives the SIPA without involving a resolver:
- `message_secret` — derived deterministically from the master secret (recoverable on any device).
- `recipient_hash = hash(message_secret ‖ v5_l2_address)`.
- `recovery_address = to_address(v5_pubkey + message_secret·G)`.
- SIPA create2 address from `(recipient_hash, recovery_address, v5_rollup_version, v5_deposit_pool, v5_subsidy_manager)`.

The three non-secret inputs come from the v5 deposit-pool config. Because the SIPA is self-generated, third-party relayers don't know to sweep it — **our migration server is the sweeper** (deploy + `sweep` → v5 inbox).

**Why SIPA over a plain L1 EOA:** privacy (`recipient_hash` hides the v5 L2 identity), gasless (the sweep is relayer-funded via tip/subsidy), counterfactual (no pre-deploy). Residual leak: an L1 observer sees `v4 portal → SIPA: ≈X` then `SIPA → v5 inbox: ≈X`; amount+timing correlation across migrants is not hidden (§11).

## 5. The migration flow (post-freeze)

On freeze, the app prompts a reload, which boots the v5 stack. Then, within one passkey-unlocked session:

1. **Derive the v5 account** counterfactually from the master secret.
2. **Discover v4 funds** against the **frozen v4 archive** — viewing-key decryption over the v4 encrypted logs + nullifier checks (a node alone gives ciphertext, not ownership). Needs read access to v4 archive data post-freeze; it persists, and refunds prove against the frozen archive root.
3. **Enumerate** notes, unclaimed deposits, unprocessed deposits (and any in-flight withdrawal). Notes come for free from the `getRefundableFrozenNotes` helper ([`frozen_notes.ts:38-71`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/oxide-client/src/frozen_notes.ts#L38-L71)) — it simulates a full-balance `withdraw` and reads the resulting nullification offchain-effects, so the circuit's own note-store walk surfaces every note without any `pxe.getNotes` facade or PXE fork. The same simulation's `.claims` effects ([`token_operations_collector.ts:94-100`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/oxide-client/src/token_operations_collector.ts#L94-L100)) surface lazy/SIPA deposits already in the local store. Deposits are **not** fully discoverable from L2, though: the deposit's `messageSecret` is off-chain (only its hash is on-chain), and unprocessed (un-absorbed) deposits never appear in the simulation. So the authoritative source for deposits is an **L1 `Deposit`-event scan** keyed by the user's SIPA addresses, joined against the local secret store, with each candidate's state probed at the freeze anchor block.
4. **Generate refund proofs** in-app (bundle size is no longer a constraint): UltraHonk/bn254 via `@aztec/bb.js` ([`refund-proof/src/index.ts`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/refund-proof/src/index.ts)); the TEE co-signs each as the second factor (the enclave co-signs, it does not prove). Proof count is the cost driver — §6.
5. **Hand off to the relayer** with `recipient` = the user's v5 SIPA. The relayer submits the refund bundles to the frozen portal, which pays the SIPA, then **sweeps** the SIPA into the v5 inbox once the refund release is L1-final.
6. **Balance appears** on v5 via **lazy claiming** — a bridged deposit's L1→L2 message is consumed inline on the recipient's next spend rather than via a dedicated claim tx, so the swept SIPA deposit is spendable (and shows in balance) without an extra transaction ([`unclaimed.nr`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/unclaimed.nr)). ~5-10 min, assuming a prompt sweep and accepted reorg risk; gating the sweep on full L1 finality pushes it out (§8).
7. The registry tag update is **not** required here (§9).

The UI encourages keeping the app open while proofs generate; minimizing total proof time is an open item (§11).

### 5a. UI/UX — minimal surface, resumable underneath

The user surface is ≈ one **Migrate** button + a progress screen + a couple of follow-up prompts; the weight is background (discovery, proof orchestration, relayer/sweeper, a crash-resilient state machine). Two waits with opposite constraints:
- **Proving** (derive → discover → prove → hand off): seconds to minutes, **user present, app foreground** (on-device proving, passkey taps). The only span the user is held — hence the minimize-proof-time goal.
- **Sweep + lazy-claim balance**: ~10 min, **user free to leave** (pure network).

Design priorities:
1. **Phased anti-panic progress** during proving — legible stages ("scanning → securing note 3/12 → submitting"), not a blank spinner. A blank long wait on a money migration makes users force-close, which breaks the flow (proving needs foreground). Progress UI is trust infrastructure.
2. **Resumability (the biggest hidden lift)** — app closed mid-proof, dead phone, or relayer hiccup must resume from the last completed proof on reopen, not restart. Refunds are idempotent (each nullifier/claim is spendable once; `withdrawalId` is deduped), so re-entry is safe; the durable state machine that drives it is the bulk of the engineering and is invisible.
3. **Bookends** — pre-freeze interstitial (§7); post-migration batched replay of saved intents + optional tag update (§9); and a one-line note when an in-flight withdrawal lands at the original L1 address rather than v5, so it doesn't read as lost funds.

The user's "mostly background" intuition is right; the trap is building a one-shot popup instead of a resumable flow.

## 6. Proving cost & batching

Refunds don't aggregate the way a withdrawal burn does, so proof count scales with fund fragmentation:

- `frozen_notes_refund` spends **≤10 notes/proof**. The cap is fixed because Noir circuits are fixed-arity (compile-time array sizes): the circuit always processes a `[note; 10]` array and pads unused slots. 10 balances batching (fewer proofs and L1 txs) against circuit size (slower client-side proving, especially on mobile) and public-input calldata + on-chain verify gas, which must stay under the per-tx gas ceiling. The constant lives in both the portal ([`TEEPortal.sol:60`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L60)) and the circuit ([`frozen_notes_refund/src/main.nr:35`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/frozen_notes_refund/src/main.nr#L35)) and must stay in sync. The portal enforces `1 ≤ count ≤ 10` and records each spent nullifier ([`:502-506`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L502-L506), [`:521-522`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L521-L522)), preventing double-refund across batches. More than 10 notes ⇒ multiple proofs.
- Deposit refunds are **one deposit per proof** ([`TEEPortal.sol:69`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol#L69)). More than 5 unclaimed/unprocessed deposits ⇒ ≥5 sequential Noir proofs.

Mitigations:

- **Note consolidation (defrag) ahead of freeze** — keep each user's note count low so the frozen-notes refund is one (or few) proofs. The preferred form is **in-circuit**: the spend loop `_subtract_balance` already greedily destroys its whole fetched page of notes into the single change note ([`main.nr:350-418`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/main.nr#L350-L418)); what caps consolidation today is the halt condition (it stops the instant the spent sum covers `amount`). Extending that halt condition with a small **consolidation budget** — keep consuming past `amount` when the last fetched page came back full — drains extra notes into the change note when fragmentation is present. This needs **no token-interface change** (same note type, same change-mint), **no client-side note count**, and preserves the TEE balance invariant (more nullifications + a larger change note; the enclave still verifies `spent + claimed == created + withdrawals` and re-checks each spent note's prior signature, [`effects.nr`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/effects.nr)). It is bounded per tx by `MAX_NULLIFIERS_PER_TX` ([`validation.nr:39-41`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/validation.nr#L39-L41)) ⇒ incremental (each transfer drives the count down, full collapse takes several), and it helps **active senders only** — a receive-only wallet doesn't run `_subtract_balance` until it spends. A full-balance self-transfer additionally claims lazy/SIPA unclaimed deposits into one note ([`main.nr:382-391`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/main.nr#L382-L391)), converting 1-deposit-per-proof refunds into the batched ≤10/proof note refund (only pre-freeze — post-freeze you can't claim). Reconcile with the change-note-minimization the deposit branch currently does ([`main.nr:373-376`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/main.nr#L373-L376)).
  - **Privacy of consolidation:** aggressive consolidation raises the per-tx nullifier count while outputs stay ~2 (change + recipient), an observable "many-in, few-out" tx shape that fingerprints wallet fragmentation/activity. Oxide does not pad tx shape — DA-component logs are chunked by actual length ([`da.nr:107-130`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/da.nr#L107-L130)). The leak is bounded (counts, not amounts or graph links), it hides among genuine large transfers, and it is moot during the uniform migration window. Keep the budget modest and/or bucket input counts to a small canonical set.
  - **Client-gated fallback (for receive-only wallets):** `balance_of_private` returns a `u128` **sum, not a count** ([`main.nr:130-132`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/main.nr#L130-L132) → [`balance.nr`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/balance.nr)), so a count needs either an extended `(sum, count)` balance read or the full-withdraw simulation from §5.3 (which yields `nullifiedNotes.length`); the app then appends a self-transfer when the count is high. Bounded by per-tx note/deposit caps ([`main.nr:57-58`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src/main.nr#L57-L58)) ⇒ run continuously (piggyback on user txs; ramp up when a repoint proposal appears). Consolidation doesn't cover paylink escrows or unabsorbed deposits.
- **Stop new inbound deposits ahead of freeze** — the resolver stops issuing/advertising new SIPA addresses for migrating users, bounding the deposit-refund count (deposits can't be batched in a circuit). Soft, team-side (the team runs the resolver); an already-known address can still receive.
- **Multicall the frozen portal** — the relayer batches refund submissions into one L1 tx to cut tx count. Bounded by the per-tx gas limit, since each refund verifies a Honk proof on-chain.
- **Batch the replayed intents** post-migration (§7) into fewer v5 txs ⇒ fewer passkey prompts, bounded by per-tx call/note limits.

Open: measure each refund circuit's gate count and the on-chain refund-tx gas — sizes proof time, multicall batching, and tip/subsidy.

## 7. Pre-freeze intent capture

In the ~1h before freeze, the app defers new user actions instead of running them on v4 (a last-minute v4 action only creates more to migrate). It **saves the user's intent as the function calls they wanted to make — no signing.** A signature can't bind to v5 notes that don't exist yet: the migrated deposits' `inbox_index`/`message_hash` are set by the post-freeze sweep, and the TEE co-signs against live v5 state.

Post-migration, once the v5 balance lands, the app **replays the saved calls** — reconstructed over the real arrived deposits, signed + co-signed + proved fresh, **batched** to cut passkey prompts (bounded by per-tx limits). The master secret is already unlocked from the migration session, so replay needs no extra explicit signing.

Edge-case convenience only (users active in the final hour); the core migration needs none of it.

## 8. Reorgs

The refund proves against the **frozen archive root** — snapshotted once at freeze and immutable — so v4 L2 reorgs are moot post-freeze (v4 no longer produces blocks). The only reorg surface is the L1 legs:
- **L1 reorg after the refund release:** the payout and the SIPA funding revert together (same L1). **Don't sweep to v5 until the refund release is L1-final** — otherwise a cross-rollup double-credit.
- **v5 inbox message reorged out:** v5 follows L1 reorgs of its own inbox, so any consumption un-credits consistently.

Net: gate the SIPA sweep on sufficient L1 confirmations — the ~5-10 min vs full-finality (~13 min+) tradeoff (§5).

## 9. Name / registry tag migration

The Registry entry holds a single `(l2Address, rollupVersion)` tuple ([`Registry.sol:156-157`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol#L156-L157)), not a per-version map — so the name resolves to exactly one rollup at a time. Resolution reverts `RollupVersionMismatch` unless the resolver's deposit-pool version equals `user.rollupVersion` ([`:232-234`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol#L232-L234)), which is what stops a sender on one version from depositing to a recipient on another. The derived CREATE2 SIPA bakes `rollupVersion`, so funds only ever route to the matching-version portal.

Migrating the name means `updateUserL2Address(v5_addr, v5)` **and** pointing at a resolver whose deposit pool is v5 (`updateUserResolver` if the old one is v4-only), so the guard passes. Both are authorized by the **user's own passkey** — a WebAuthn/R1 assertion verified in `_verifyOperationAuthorizedByUser` ([`:453-483`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol#L453-L483)), single-use per `(userIdentifier, nonce)` with old→new values bound into the challenge ([`:486-510`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol#L486-L510)). The check is signature-based, not `msg.sender` ⇒ **delegatable** (passkey signs, relayer submits, gasless). `userIdentifier`/`nameHash` are stable, so the **name survives** — only the pointer moves. No domain-owner involvement for address updates (that gate applies only to name-hash changes, [`:202-203`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol#L202-L203)).

Done as the final, optional step once the v5 account is usable — needed only to *receive* from others. The L2 side of the resolver (the Publisher contract that broadcasts SIPA notes) is stateless fire-and-forget; the authoritative registry state is on L1, so migrating the tag is purely an L1 Registry update.

## 10. Stragglers & version scope

A frozen portal stays refundable forever (one-shot snapshot, never expires). So:
- A user who never reloads post-freeze recovers later through the same in-app flow (while the app still carries the v4 stack), or via `refund.zk.money`.
- **v6-skippers** — a user still on v4 when v6 is canonical uses `refund.zk.money`, which carries the all-versions refund stack. Memory-constrained proving on the website is the one place delegated proving matters; the in-app consecutive case proves locally.

## 11. Open items

- **Measure** each refund circuit's gate count and the refund-tx on-chain gas (sizes proof time, multicall batching, subsidy).
- **Multicall** feasibility/limits on the frozen portal.
- **Minimize** total refund-proof generation time (keep-app-open UX).
- **Freeze-new-deposits** mechanism (resolver stops advertising) and its timing.
- **Consolidation/defrag** — pick the in-circuit vs client-gated form; measure consolidation tx cost vs. saved migration proofs to tune always-on vs pre-migration policy.
- **Tip/subsidy funding** for refund submission + SIPA sweep, so the user nets the full amount.
- **Amount-correlation privacy** at the SIPA hop — accept vs bucket/jitter.
- **Freeze runbook** — who sends the freeze tx and exactly when (operational; low-stakes since refunds never expire).
- **Aztec governance timelock value** + live proposal state — read off the live contract to pin `T`'s lead time.

## 12. End-to-end timeline (`T` = Aztec repoint executable-at)

1. **T − days:** v5 oxide fully live (portal/pool/resolver/sweeper); v5 app approved in the store; v4 app ships the post-freeze migration flow + "update" redirect; team tracks Aztec's repoint proposal ⇒ knows `T`.
2. **~T − 1h:** team signal ⇒ app stops advertising new deposit addresses and defers new actions to v5 (saving intents as function calls).
3. **~T: freeze** — team (or anyone) freezes the v4 portal at/after repoint.
4. **User reloads → v5:** derive v5 account → discover funds against the frozen v4 archive → generate refund proofs (TEE co-signs) → relayer submits (recipient = v5 SIPA) → sweep to v5 inbox.
5. **~5-10 min later:** balance appears on v5 as lazily-claimed deposits.
6. **Replay** the saved intents as batched v5 txs.
7. **Optional:** update the L1 registry tag → v5 (passkey-signed, delegated) so others can pay the v5 address.
8. **Stragglers / v6-skippers:** recover later via the same flow or `refund.zk.money` — the frozen portal never stops being refundable.

## Key source references (Oxide repo)

Pinned at [`d14aeb0`](https://github.com/aztec-labs-eng/oxide/tree/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9):

- [`l1-contracts/src/oxide/TEEPortal.sol`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/l1-contracts/src/oxide/TEEPortal.sol) — freeze + snapshot, frozen reverts, free-form recipient, refund verification, version binding.
- [`engineering-design-docs/oxide.md`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/engineering-design-docs/oxide.md) — Forced Rollup Migration, in-flight withdrawal frozen boundary.
- [`engineering-design-docs/sipa.md`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/engineering-design-docs/sipa.md) — SIPA derivation, resolver, recipient reconstruction.
- [`noir-projects/asserted_token_contract/src/`](https://github.com/aztec-labs-eng/oxide/tree/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/asserted_token_contract/src) — `main.nr` (`_subtract_balance`, lazy-deposit claim), `unclaimed.nr` (lazy claiming), `effects.nr` (TEE balance invariant), `da.nr`, `validation.nr`, `balance.nr`.
- [`noir-projects/frozen_notes_refund/src/main.nr`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/noir-projects/frozen_notes_refund/src/main.nr) — frozen-notes refund circuit (≤10 cap).
- [`oxide-infra/shared-l1/src/registry/Registry.sol`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/oxide-infra/shared-l1/src/registry/Registry.sol) — name tag tuple, version guard, passkey auth, address update.
- [`yarn-project/oxide-client/src/`](https://github.com/aztec-labs-eng/oxide/tree/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/oxide-client/src) — `frozen_notes.ts` / `frozen_deposit.ts` / `unprocessed_deposit.ts` (refund builders), `token_operations_collector.ts` (effect parsing), `spend_metadata.ts` (rollup-independent keys), `l1_operations.ts`.
- [`yarn-project/refund-proof/src/index.ts`](https://github.com/aztec-labs-eng/oxide/blob/d14aeb0e5698e3b139b26aed1d9d1af0a09fe4a9/yarn-project/refund-proof/src/index.ts) — client UltraHonk/bn254 proof generation.
