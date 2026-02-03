```md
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

## 4. Components

### 4.1 Mobile app (Obsidion)

- Produces App Attest assertions bound to a request payload.
- Maintains a local view of user notes (PXE/local DB) to help compute/verify commitment updates.

### 4.2 Backend

- Verifies App Attest assertions.
- Tracks state changes and maintains a **per-user state commitment**.
- Periodically computes a Merkle tree over `(leaf = H(pk_user, state_commitment))`.
- Publishes `root_epoch` to the new rollup Migration contract.
- Optionally publishes a transparency log / anchors roots to L1 for auditability.

### 4.3 Migration contract (Rollup B)

- Stores one or more published `root_epoch` values.
- Verifies:
  - leaf inclusion,
  - user key ownership,
  - App Attest verification (on-chain),
  - storage proofs against old rollup roots relayed to B,
  - migration nullifier uniqueness,
- Mints migrated notes/state on B.

### 4.4 Root relay / registry (Rollup B)

- Receives old rollup roots via L1↔L2 messaging (existing Aztec mechanism / registry).
- Migration contract queries it to validate storage proofs against old roots.

---

## 5. Data model

### 5.1 User identity key (migration key)

- We bind migration authorization to a stable public key `pk_user`.
- Proposed: use **address tagging key** as migration key (per Mike: not used elsewhere currently).
- The user proves knowledge of its secret key at claim time.

### 5.2 Per-user state commitment

- `state_commitment_u = Commit( S_u )`
- `S_u` = canonical representation of all migratable states belonging to user _for whitelisted
  contracts_.
- Canonicalization details are **TBD**, but must cover:
  - incoming notes (even if user does not initiate an action),
  - some nullified/spent notes depending on state type (TBD),
  - optional public state (C) inclusion (TBD).

### 5.3 Leaf format

- `leaf_u = H( pk_user || state_commitment_u )`

This gives:

- key ownership check (prove you know secret for `pk_user`),
- a stable binding between “who you are” and “what state set you’re allowed to migrate.”

### 5.4 Epoch root

- At epoch `E`, backend publishes:
  - `root_E = MerkleRoot( { leaf_u } )`
  - plus metadata: `E`, `old_rollup_id`, `new_rollup_id`, `whitelist_hash`, `cutoff_height?` (TBD)

---

## 6. Scope: contracts and state types

We define a **whitelist of contracts** and per-contract state items to include in commitments /
migration.

### 6.1 State type classification

- **A. Private, user-owned** (primary)
- **C. Public, user-owned** (TBD: might be included; public state can still be corrupted by
  soundness bugs)

### 6.2 Current inventory (from team)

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

- send_to_email_note: A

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

> **Note:** D (admin/config) is not migrated through per-user state commitments; it lives in config
> and is redeployed/initialized separately.

---

## 7. Flow: steady-state operation (Rollup A)

### 7.1 App Attest gating

For any user-initiated on-chain action from Obsidion:

1. App produces App Attest assertion over payload `P` (includes tx intent hash).
2. Backend verifies App Attest (Apple chain + SE signature) and payload binding.
3. Backend only updates the user’s commitment if the action is App-Attested.

### 7.2 Commitment updates

Backend maintains `state_commitment_u` by observing state transitions affecting user:

- Outgoing (user spends notes)
- Incoming (user receives notes)
- Changes in included public mappings (TBD)

**Important correction:** commitment must account for **incoming notes** and state changes not
initiated by user. PXE/local DB should have notes; backend must be able to incorporate them. Public
state tracking remains TBD.

### 7.3 Canonicalization (TBD)

We must define:

- which note types per contract count (whitelisted),
- ordering/canonicalization of elements,
- inclusion/exclusion of nullified/spent notes based on state type.

---

## 8. Migration preparation (between A → B)

### 8.1 Freeze UX

- Freeze the UI for new state transitions at a chosen migration cutoff moment (policy-level).
- Continue to allow users to execute the migration flow.

### 8.2 Publish migration root

Backend builds Merkle tree for epoch `E_migrate`:

- `root_migrate = MerkleRoot( leaf_u )` Then publishes it to the Migration contract on Rollup B.

### 8.3 Root relay availability

Ensure Rollup B has access to:

- old rollup note hash tree roots,
- old rollup nullifier tree roots, via registry on B (relayed from L1).

---

## 9. Flow: user migration transaction (on Rollup B)

### 9.1 Inputs

User submits to Migration contract:

- `pk_user`
- Merkle proof: `leaf_u ∈ root_migrate`
- ZK proof of knowledge of secret key for `pk_user` (migration key)
- App Attest proof/artifact (verifiable on-chain) bound to the migration request payload
- Old-rollup storage proofs for each migrated note:
  - inclusion proof under old note hash root
  - nullifier status proof (spent/unspent as required)
- Migration nullifier (or derivation inputs)

### 9.2 On-chain checks (Migration contract)

1. **Root check**

   - `root_migrate` is registered for epoch `E_migrate`.

2. **Leaf inclusion**

   - verify Merkle proof for `leaf_u = H(pk_user, state_commitment_u)`.

3. **Key ownership**

   - verify user knows secret for `pk_user` (ideally ZK, so `pk_user` not linkable beyond what’s
     already public).

4. **App Attest verification (NEW REQUIREMENT)**

   - verify App Attest attestation/assertion on-chain.
   - payload must commit to:
     - `root_migrate`, epoch `E_migrate`
     - `pk_user` (or leaf hash)
     - list hash of notes being migrated (to prevent substitution)
     - nonce/expiry
   - **TBD:** cost/feasibility of verifying App Attest in Noir/on-chain; may require optimized
     verification or alternate attestation format.

5. **Old-rollup storage proofs**

   - For each note migrated:
     - verify inclusion in old note tree under a trusted old root,
     - verify nullifier/spent status consistent with migration rules for that state type.

6. **Migration nullifier**

   - compute and record a migration nullifier to prevent double migration:
     - `mig_null = H(domain, pk_user, epoch, optional note_hashes...)`
   - revert if already used.

7. **Issue/mint state on Rollup B**
   - mint corresponding notes / public state updates on B.

> **Critical TODO:** note issuance/minting logic is not well brainstormed yet and must be treated as
> one of the top design risks.

---

## 10. Hard problems / risks

### 10.1 Note issuance logic on Rollup B (TOP TODO)

We must specify:

- how each whitelisted contract’s states are recreated,
- how to batch minting efficiently,
- how to avoid creating malformed or inconsistent state bundles,
- how to handle state types that require nullified/spent history.

### 10.2 Canonical “all notes belonging to user” definition (TBD)

- Contract whitelist: **defined**
- Ordering/canonicalization: **TBD**
- Spent/nullified inclusion rules: **TBD, state-type-dependent**
- Public state inclusion: **TBD** (public can still be corrupted; might need separate handling)

### 10.3 Completeness (incoming notes)

Incoming notes must be included; PXE/local DB should contain them, but:

- backend must reconcile and update commitments reliably.

### 10.4 Reorg/finality & timing (TBD)

- When do we consider a commitment “final”?
- If L1/L2 reorg happens, do we roll back commitments?
- What is the migration cutoff policy?

### 10.5 Backend wrong / disputes (BIG ISSUE)

If backend publishes a wrong leaf/root:

- user migration fails,
- and resolution can become manual (custodial-like experience).

We need a dispute strategy that does not destroy privacy:

- transparency receipts,
- append-only logs,
- proof-of-inclusion receipts delivered to users,
- possibly publishing roots to L1 as public checkpoints.

### 10.6 Worst-case soundness poisons checkpoints

If we detect catastrophic soundness:

- we do **not** use this migration flow,
- we do **not** deploy/enable migration contract on B,
- and we assume the old rollup state is untrustworthy to migrate.

---

## 11. Strengthening measures (incorporating “make it more solid”)

### 11.1 Append-only transparency log for roots

- Backend publishes `root_E` in an append-only log.
- Users can fetch a **receipt**: Merkle proof that their `leaf_u` was included at epoch `E`.

### 11.2 Optional L1 anchoring

- Periodically anchor `root_E` to L1 (minimal data: epoch + root hash).
- This improves accountability (backend can’t silently rewrite history without leaving traces).

### 11.3 Epoch-based checkpointing

Instead of updating the migration root continuously:

- define discrete epochs (e.g., daily, per N blocks). Benefits:
- reduces linkability/timing side-channels,
- reduces operational complexity,
- produces a cleaner snapshot for migration.

### 11.4 Leaf binding strategy

Use:

- `leaf_u = H(pk_user, state_commitment_u)` and bind all migration requests to `pk_user` + epoch +
  note list hash.

Avoid a second “Merkle root of pubkeys” unless we need rotation/recovery semantics.

---

## 12. Open questions / TODO list

### Core TODOs

- **(P0)** Define issuance/minting logic on Rollup B per whitelisted state item.
- **(P0)** Define canonicalization of `S_u` (ordering, spent inclusion rules, state-type mappings).
- **(P0)** Confirm feasibility/cost of **on-chain App Attest verification** in the Migration
  contract.
- **(P1)** Define dispute / correction mechanism when backend root is wrong.
- **(P1)** Define epoch policy and finality handling (reorg strategy).
- **(P2)** Decide scope for public user-owned state (C): include in commitment vs migrate
  separately.
- **(P2)** Define key rotation / recovery implications for `pk_user` (address tagging key).

### Safety / policy TODOs

- Define what “soundness bug detected” means operationally and how we disable migration contract
  deployment.
- Define “freeze UI” policy and acceptable user actions during migration window.

---

## 13. Summary (why this is our best idea _right now_)

This approach is framed as:

- **Most trustless and soundness-bug resistant approach we can think of rn**, within realistic
  constraints.
- Strongly reduces **rogue-client** attack surfaces by requiring App Attest and binding migration to
  an Obsidion-controlled update path.
- Preserves privacy better than full backend ledgering by storing **commitments/hashes**, not raw
  balances or plaintext note contents (though linkability risks remain).
- Avoids relying on rollup governance modes; uses a simpler “publish root + prove inclusion + prove
  storage + attestation” workflow.

Main risks:

- backend correctness and censorship power,
- on-chain App Attest verification cost,
- hardest part: robust issuance/minting + canonicalization.

---
```
