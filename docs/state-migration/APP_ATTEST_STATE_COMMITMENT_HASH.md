# Obsidion State Migration v0 — App Attest + User State Commitments

> **Status:** Draft / internal spec proposal  
> **Goal:** Align on a migration design that is (a) **as trustless as we can make it right now**,
> (b) **more resistant to rogue-client attack surfaces**, and (c) minimizes privacy leakage (store
> commitments, not raw states).  
> **Non-goal:** Guarantee safety under **worst-case catastrophic proving soundness failure**. If we
> detect “everything is forgeable,” we **do not deploy** this migration contract and instead
> **abandon/rollback** the migration plan.

---

## 0. Background (Aztec Alpha reality)

- In early Aztec (Alpha), upgrades may deploy a **fresh rollup from genesis**, i.e., **L2 state is
  not automatically carried over**.
- Apps with meaningful L2 state (private notes, public mappings, credentials, NFTs, etc.) need
  **application state migration** patterns.

Key pain: privacy can hide exploits, and carrying forward exploited state is dangerous. We want a
migration mechanism that:

- reduces attack surfaces (especially rogue clients),
- preserves privacy where possible,
- gives decent UX,
- keeps the trust assumptions explicit.

---

## 1. Problem statement

We need a way to migrate user-owned state from Rollup A (old) to Rollup B (new) for:

- **A. Private, user-owned state** (primary focus)
- **C. Public, user-owned state** (TBD; might be simpler but still can be impacted by soundness
  bugs)

We want to support a set of **whitelisted contracts**, not arbitrary contracts, to keep the scope
auditable and manageable.

We also want resistance against:

- rogue clients (custom wallets / exported accounts),
- off-app crafted tx shapes,
- spam/griefing,
- partial soundness issues (where some constraints fail but not total “anything verifies”).

---

## 2. Design summary (one paragraph)

We maintain, off-chain, a **per-user state commitment** that is updated only when actions are **App
Attest–validated** (i.e., originated from our genuine mobile app on genuine hardware). At migration
time, we publish a Merkle root of per-user leaves to a **Migration contract on the new rollup**.
Users then submit a migration transaction that proves:

1. **key ownership** (via a leaf binding `H(pk_user, state_commitment)`),
2. **App Attest validity** (verified on the Migration contract on Rollup B),
3. **old-rollup storage proofs** for the notes they are migrating (against old roots relayed into
   Rollup B),
4. **replay protection** via a migration nullifier.  
   The contract then mints the corresponding state on Rollup B.

---

## 3. Threat model

### 3.1 What we aim to defend against

- **Rogue-client transactions**: user exports account to another client and crafts unusual txs or
  exploit-triggering shapes.
- **Off-app abuse at scale**: bots / scripts spamming operations that would burn relayer sponsorship
  or brute-force odd input patterns.
- **Some classes of “partial soundness”**: cases where attackers need freedom to shape tx inputs in
  ways our app would never emit.

### 3.2 What we do NOT claim to defend against

- **Worst-case soundness collapse** where old rollup can fabricate arbitrary state, nullifiers,
  inclusion proofs, or rewrite any history at any height.
  - If we detect/strongly suspect this, the policy is: **do not deploy the migration contract** on
    Rollup B (or disable it) and treat the migration plan as aborted.

### 3.3 Centralization / custody posture

This design introduces **gatekeeping risk**:

- The backend publishes a Merkle root of user commitments. Omitting or freezing updates can
  **censor** migration.
- This is not intended to be custodial ownership of user funds, but it does create **migration
  dependence** on our published root. Mitigation strategy: transparency logs + receipts + public
  anchoring (see §10).

---

## 4. Scope clarifications: incoming notes + token notes

### 4.1 Token notes are OUT OF SCOPE for this migration design

- **Token note migrations (L1-backed via portal)** are **not covered** by this commitment-root
  approach.
- Token migration is expected to be handled via a **separate token-portal/L1-anchored path**,
  potentially including the App Attest + backend gating idea discussed for withdrawals.

### 4.2 Incoming note concern (updated)

Earlier we flagged that “incoming notes” are tricky because a rogue client could send poisoned notes
to a user.

**Updated position:**

- For the majority of the **non-token private A-states** we plan to migrate (e.g., module notes,
  signing key notes, account initialization notes), **notes are not expected to be created by third
  parties**. They are “internal-only” notes created by our own account/app flows.  
  → This makes the “poisoned incoming note” issue **mostly not applicable** for those note types.

**Exception: `pay-to-email`**

- `pay-to-email` is special and **likely involves third-party initiated flows and/or token-note
  interactions**.
- This makes it the one place where “incoming notes” could be real, and where the migration approach
  becomes ambiguous:
  - Can/should `pay-to-email` state be migrated under this commitment-root scheme?
  - Or should it be migrated under the **token-portal App Attest / L1-anchored** model (since it
    ultimately moves value)?
  - Or does it require a new hybrid model (e.g., recipient acceptance, staged settlement, or
    portal-based reissuance)?
- **Decision:** mark `pay-to-email` migration as a **separate brainstorming track** / explicit TODO
  (see §12).

---

## 5. Components

### 5.1 Mobile app (Obsidion)

- Produces App Attest assertions bound to a request payload.
- Maintains a local view of user notes (PXE/local DB) to help compute/verify commitment updates.

### 5.2 Backend

- Verifies App Attest assertions.
- Tracks state changes and maintains a **per-user state commitment**.
- Periodically computes a Merkle tree over `(leaf = H(pk_user, state_commitment))`.
- Publishes `root_epoch` to the new rollup Migration contract.
- Optionally publishes a transparency log / anchors roots to L1 for auditability.

### 5.3 Migration contract (Rollup B)

- Stores one or more published `root_epoch` values.
- Verifies:
  - leaf inclusion,
  - user key ownership,
  - App Attest verification (on-chain),
  - storage proofs against old rollup roots relayed to B,
  - migration nullifier uniqueness,
- Mints migrated notes/state on B.

### 5.4 Root relay / registry (Rollup B)

- Receives old rollup roots via L1↔L2 messaging (existing Aztec mechanism / registry).
- Migration contract queries it to validate storage proofs against old roots.

---

## 6. Data model

### 6.1 User identity key (migration key)

- We bind migration authorization to a stable public key `pk_user`.
- Proposed: use **address tagging key** as migration key (per Mike: not used elsewhere currently).
- The user proves knowledge of its secret key at claim time.

### 6.2 Per-user state commitment

- `state_commitment_u = Commit( S_u )`
- `S_u` = canonical representation of all migratable states belonging to user _for whitelisted
  contracts_.
- Canonicalization details are **TBD**, but must cover:
  - incoming notes **only where applicable** (see §4.2),
  - some nullified/spent notes depending on state type (TBD),
  - optional public state (C) inclusion (TBD).

### 6.3 Leaf format

- `leaf_u = H( pk_user || state_commitment_u )`

### 6.4 Epoch root

- At epoch `E`, backend publishes:
  - `root_E = MerkleRoot( { leaf_u } )`
  - plus metadata: `E`, `old_rollup_id`, `new_rollup_id`, `whitelist_hash`, `cutoff_height?` (TBD)

---

## 7. Scope: contracts and state types (current inventory)

### 7.1 State type classification

- **A. Private, user-owned** (primary)
- **C. Public, user-owned** (TBD: public can still be corrupted by soundness bugs)

### 7.2 Current inventory (from team)

#### Account contract

- nullified initialized notes: A
- module notes: A
- signing pubkey notes: A

#### Email registry

- emails (pub): C
- (admin/config items are D; handled separately)

#### Identity registry

- zkPassportIDtoAddress: C
- addressToZKPassportID: C

#### Pay-to-email

- send_to_email_note: A **(SPECIAL / TODO — see §12)**

#### Auth module

- index_to_public_keys: A

#### Recovery

- recovery_notes: A
- nullified_recovery_notes: C
- recovery_validity_info: C

#### Auto-shielder

- is_token_shield_enabled: C

#### Token bridge

- config: D (not migrated via this mechanism)
- **token notes:** out of scope for this approach (§4.1)

---

## 8. Flow: steady-state operation (Rollup A)

### 8.1 App Attest gating

For any user-initiated on-chain action from Obsidion:

1. App produces App Attest assertion over payload `P` (includes tx intent hash).
2. Backend verifies App Attest (Apple chain + SE signature) and payload binding.
3. Backend only updates the user’s commitment if the action is App-Attested.

### 8.2 Commitment updates

Backend maintains `state_commitment_u` by observing state transitions affecting user:

- Outgoing (user spends notes)
- Incoming notes: **generally not applicable for internal-only non-token notes**, but may apply for
  `pay-to-email` and any future modules that allow third-party sends (TBD)
- Changes in included public mappings (TBD)

### 8.3 Canonicalization (TBD)

We must define:

- which note types per contract count (whitelisted),
- ordering/canonicalization of elements,
- inclusion/exclusion of nullified/spent notes based on state type.

---

## 9. Migration preparation (between A → B)

### 9.1 Freeze UX

- Freeze the UI for new state transitions at a chosen migration cutoff moment (policy-level).
- Continue to allow users to execute the migration flow.

### 9.2 Publish migration root

Backend builds Merkle tree for epoch `E_migrate`:

- `root_migrate = MerkleRoot( leaf_u )` Then publishes it to the Migration contract on Rollup B.

### 9.3 Root relay availability

Ensure Rollup B has access to:

- old rollup note hash tree roots,
- old rollup nullifier tree roots, via registry on B (relayed from L1).

---

## 10. Flow: user migration transaction (on Rollup B)

### 10.1 Inputs

User submits to Migration contract:

- `pk_user`
- Merkle proof: `leaf_u ∈ root_migrate`
- ZK proof of knowledge of secret key for `pk_user` (migration key)
- App Attest proof/artifact (verifiable on-chain) bound to the migration request payload
- Old-rollup storage proofs for each migrated note:
  - inclusion proof under old note hash root
  - nullifier status proof (spent/unspent as required)
- Migration nullifier (or derivation inputs)

### 10.2 On-chain checks (Migration contract)

1. Root registered
2. Leaf inclusion
3. Key ownership
4. **App Attest verification**
   - payload commits to root/epoch + pk_user + note-list hash + nonce/expiry
5. Old-rollup storage proofs
6. Migration nullifier uniqueness
7. Mint migrated state on Rollup B (**TOP TODO: issuance logic**)

---

## 11. Strengthening measures (make it more solid)

### 11.1 Append-only transparency log for roots

- Backend publishes `root_E` in an append-only log.
- Users can fetch a receipt: Merkle proof of their leaf inclusion at epoch `E`.

### 11.2 Optional L1 anchoring

- Periodically anchor `root_E` to L1 (epoch + root hash).
- Improves accountability and reduces silent rewrite risk.

### 11.3 Epoch-based checkpointing

- Discrete epochs reduce linkability and complexity and produce cleaner snapshots.

### 11.4 Leaf binding strategy

- `leaf_u = H(pk_user, state_commitment_u)`
- Avoid separate pubkey tree unless needed for rotation/recovery.

---

## 12. Open questions / TODO list (updated)

### Core TODOs

- **(P0)** Define issuance/minting logic on Rollup B per whitelisted state item.
- **(P0)** Define canonicalization of `S_u` (ordering, spent inclusion rules, state-type mappings).
- **(P0)** Confirm feasibility/cost of on-chain App Attest verification in the Migration contract.

### Pay-to-email (SPECIAL / P0–P1)

`pay-to-email` likely touches token flows and/or third-party initiated “incoming” state. We must
decide whether it should:

- be excluded from this migration mechanism entirely, and handled by the **token portal /
  L1-anchored** migration path, or
- be split into two parts:
  - non-token metadata migrated here,
  - value settlement handled via portal path, or
- adopt a hybrid scheme (recipient acceptance, staged settlement, etc.)

**Action:** dedicated brainstorming and design decision for `pay-to-email` migration.

### Other TODOs

- **(P1)** Dispute/correction mechanism when backend root is wrong.
- **(P1)** Epoch policy + finality / reorg strategy.
- **(P2)** Public user-owned state (C): include in commitment vs migrate separately (still TBD;
  public can be corrupted too).
- **(P2)** Key rotation / recovery implications for `pk_user`.

---

## 13. Summary

This approach is framed as:

- **Most trustless and soundness-bug resistant approach we can think of rn** (short of full L1
  anchoring everywhere).
- Strongly reduces rogue-client attack surfaces via App Attest + backend-root inclusion.
- Privacy-preserving relative to backend-ledgering: store commitments/hashes, not raw values (but
  consider linkability).
- Main risks: backend correctness + censorship, App Attest on-chain cost, issuance/canonicalization
  complexity.
- `pay-to-email` is the primary tricky exception and needs focused design.
