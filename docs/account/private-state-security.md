---
title: Private State Security Analysis for Account Contracts
---
# Private State Security Analysis for Account Contracts

This document analyzes the security and privacy implications of using private state variables
(specifically `SinglePrivateImmutable`) for account contract control-plane state — concretely, the
alpha account's `enabled_keys` map. It describes the relevant parts of Aztec's private execution
model, data-integrity guarantees, and threat model.

**Audience**: Obsidion account maintainers, Aztec developers

> **Model note.** This analysis was originally written for the earlier **modular** account design,
> where an external authenticator module contract performed signature verification and the account
> stored `enabled_authenticators`. The current **alpha** account
> ([`ObsidionAccountAlpha`](../../packages/contracts/contracts/alpha/alpha_account/src/main.nr))
> is **non-modular**: it verifies the passkey signature **inline** and stores
> `enabled_keys: Map<key_id, SinglePrivateImmutable<BoolNote>>` (`main.nr:40-44`). This doc has been
> updated to the `enabled_keys` model. The private-state conclusions are unchanged because
> `enabled_keys` uses the same `SinglePrivateImmutable<BoolNote>` pattern: non-membership cannot be
> proven, keys cannot be disabled, keys are append-only, and compromise requires migration. The
> non-modular design removes the compromised-authenticator-module attack described below. See
> [`README.md`](./README.md) for the current account model.

---

## Table of Contents

1. [Background: How Private State Works](#background-how-private-state-works)
2. [The Data Integrity Problem](#the-data-integrity-problem)
3. [The Nullifier Query Privacy Leak](#the-nullifier-query-privacy-leak)
4. [Key Hierarchy and Attack Surface](#key-hierarchy-and-attack-surface)
5. [Threat Model for Account Control-Plane State](#threat-model-for-account-control-plane-state)
6. [Conclusion and Recommendations](#conclusion-and-recommendations)

---

## Background: How Private State Works

### Note Hash Tree vs Nullifier Tree

Aztec uses two trees for private state:

| Tree               | Purpose                     | Properties                            |
| ------------------ | --------------------------- | ------------------------------------- |
| **Note Hash Tree** | Stores commitments to notes | Append-only, notes never removed      |
| **Nullifier Tree** | Tracks spent/consumed notes | Append-only, nullifiers never removed |

Deleting private state does not remove the note hash. It adds a nullifier that marks the note as
spent.

### State Variable Types

| Type                     | Read Pattern               | Write Pattern             | Use Case                |
| ------------------------ | -------------------------- | ------------------------- | ----------------------- |
| `SinglePrivateImmutable` | Read-only (no nullifier)   | Initialize once           | Config, permanent state |
| `PrivateImmutable`       | Read-only (no nullifier)   | Initialize once per owner | Per-user config         |
| `PrivateMutable`         | Nullify + recreate on read | Nullify + create          | Mutable private state   |
| `PublicMutable`          | Direct read                | Direct write              | Public state            |

### Proof constraints

| Proof Type               | Constrained? | Mechanism                                 |
| ------------------------ | ------------ | ----------------------------------------- |
| Note exists              | Yes          | Merkle membership proof in note hash tree |
| Note does not exist      | No           | Same problems as nullifier non-membership |
| Nullifier exists         | Yes          | Merkle membership proof in nullifier tree |
| Nullifier does not exist | No           | See explanation below                     |

**Constraint:** A circuit cannot constrain that a nullifier does not exist for several reasons:

1. **ZK circuits can't prove failure**: A membership proof works by providing a valid Merkle path.
   If the nullifier doesn't exist, you can't provide a path. But the circuit can't distinguish
   between "nullifier doesn't exist" and "prover chose not to provide a valid path." There's no
   equivalent of `try-catch` in a ZK circuit. The circuit can constrain a valid membership proof but
   cannot constrain the absence of one.

2. **Tree changes between proof and inclusion**: Even if you could prove non-membership at block N,
   by the time your transaction is included (block N+k), someone else might have added that
   nullifier. Your "doesn't exist" proof becomes stale.

3. **Private functions read from historical state**: A private function always reads from a tree
   root of some _previous_ block, not the current one. After you submit your tx, it will end up
   somewhere in the middle of a block, and there will have been other txs earlier in that block. A
   private function cannot see the nullifiers that were emitted earlier in the block, so it cannot
   be sure that someone hasn't already used that nullifier earlier in the same block.

4. **Transaction ordering uncertainty**: Even if the prover and sequencer cooperate to place the
   transaction first in a block (reading from the previous block's nullifier tree root), a private
   function cannot prove that the transaction will remain first. The sequencer can reorder it.

### Membership and non-membership proofs

**Membership proof (nullifier exists)** — not affected by staleness:

```
Block N: You prove nullifier X exists (membership proof)
Block N+1: More nullifiers added to tree
Block N+5: Your tx included

Still valid because:
- Nullifier tree is append-only (nullifiers never removed)
- Nullifier X was in tree at block N
- Nullifier X is still in tree at block N+5
- Your historical proof remains valid
```

**Non-membership proof (nullifier does not exist)** — affected by staleness:

```
Block N: You prove nullifier X doesn't exist
Block N+1: Someone else emits nullifier X
Block N+5: Your tx included

Invalid because:
- You proved "X doesn't exist" at block N
- But X was added at block N+1
- By block N+5, X exists
- The proof no longer represents current state
```

### Knowledge of `nsk` does not prove non-membership

Knowing `nsk` may make one user the only expected source of a nullifier, but the protocol cannot
verify that assumption:

1. **The circuit doesn't know you're the only emitter**: The ZK circuit is general-purpose. It has
   no way to verify your claim that "only I can emit this nullifier." Even if it's logically true
   (because you control `nsk`), there's no constraint that proves it.

2. **Protocol must be designed for the general case**: The kernel circuit validates all nullifier
   read requests against a historical tree root. It cannot special-case "trust the prover's claim
   that they're the only one who could emit this."

3. **No protocol request**: Aztec's protocol does not expose a
   `push_nullifier_non_membership_request` function. The only constrained nullifier check is
   `push_nullifier_read_request` which proves _existence_. Non-membership proofs would require:
   - A different circuit structure (indexed Merkle tree non-membership)
   - Validation against _current_ state (not historical)
   - Which is impossible in private execution (you don't know current state)

### Kernel enforcement

The private kernel reset circuit validates nullifier read requests in `reset_output_validator.nr`:

```noir
// From aztec-packages/noir-projects/noir-protocol-circuits/.../reset_output_validator.nr
fn validate_validation_requests(...) {
    let tree_snapshots = self.previous_kernel.constants.anchor_block_header.state.partial;

    // nullifier_read_requests validated against HISTORICAL root
    ReadRequestValidator {
        read_requests: validation_requests.nullifier_read_requests,
        tree_root: tree_snapshots.nullifier_tree.root,  // ← anchor block's root
        // ...
    }.validate();
}
```

The kernel enforces these constraints:

1. **Historical root**: The `tree_root` comes from
   `anchor_block_header.state.partial.nullifier_tree.root` — this is a snapshot from a previous
   block, not the current state.

2. **Only membership is validated**: `validate_settled_read_requests` performs a Merkle membership
   check (`check_membership`). There is no non-membership validation path.

3. **Membership against historical root is safe**: Because the nullifier tree is append-only, if a
   nullifier existed at the anchor block, it still exists now. The historical proof remains valid.

4. **Non-membership would be unsafe**: If you proved "X not in tree at anchor block," by the time
   your transaction is included, X might have been added. The protocol does not implement this
   request.

### `push_nullifier_read_request` behavior

`push_nullifier_read_request` doesn't return a boolean—it adds a **constraint** that the kernel must
verify:

```noir
// This doesn't return bool - it adds a constraint
self.context.push_nullifier_read_request(nullifier, contract_address);
```

The verification flow:

1. **Your circuit**: Calls `push_nullifier_read_request(nullifier)` → Adds constraint: "kernel must
   verify this nullifier exists"

2. **Kernel**: Receives the constraint, tries to produce Merkle inclusion proof

3. **Two outcomes**:
   - Nullifier exists → Kernel produces valid proof → Constraint satisfied → transaction proceeds
   - Nullifier does not exist → Kernel cannot produce proof → Constraint fails → transaction fails

Proving existence works because the transaction fails if the item does not exist, not because the
circuit returns `true` or `false`.

### Non-membership requirement for enabled keys

For `enabled_keys`, we want to verify: **"Is this signing key ENABLED?"**

The state model:

```
Enable:  Create note with boolean=true
Disable: Nullify that note (emit its nullifier)

"Enabled"  = Note exists AND nullifier does not exist
"Disabled" = Note exists AND nullifier exists
```

To prove **"key is ENABLED"**, we need:

```
1. Note exists              → Can prove (push_note_hash_read_request)
2. Nullifier does not exist → Cannot prove (non-membership is impossible)
```

The circuit can prove only note existence. Nullifier membership
(`push_nullifier_read_request`) proves that an item is disabled, not that it is enabled.

**Available alternatives:**

1. **Public check**: Public execution can verify non-membership with an indexed Merkle tree.
2. **Emit nullifier**: Instead of proving non-existence, emit the nullifier. If it already exists,
   the collision causes the transaction to fail. This is the `PrivateMutable` pattern.

---

## The Data Integrity Problem

### The "Stale Read" Attack

From a Discord discussion with Mike (Aztec team):

> Suppose the historic sequence of values within a note changed over time from 1 to 2 to 3. To
> change from 1 to 2, the note containing 1 was nullified. To change from 2 to 3, the note
> containing 2 was nullified. If the user reads a note for this state variable without nullifying
> it, the user can "lie" and claim the current note is 1 or 2. But that's not the current state;
> it's 3.

### `PrivateMutable` behavior

```noir
pub fn get_note(self) -> NoteMessage<Note> {
    let (retrieved_note, note_hash_read) = get_note(self.context, ...);

    // EMIT THE NULLIFIER - if note was already nullified, collision = tx fails
    destroy_note_unsafe(self.context, retrieved_note, note_hash_read);

    // Recreate with new nullifier for future reads
    create_note(self.context, self.owner, self.storage_slot, retrieved_note.note)
}
```

Every read:

1. Emits the note's nullifier
2. If note was already nullified → nullifier collision → transaction fails
3. Creates a new note with the same value but different nullifier

This adds a nullification and note creation to every read, but guarantees current state.

### The "Nullifiable Private Immutable" Pattern

The proposed pattern for account control-plane state such as `enabled_keys` would require:

1. **Enable**: Create a `SinglePrivateImmutable<BoolNote>` with `boolean = true`
2. **Disable**: Nullify the note using `destroy_note_unsafe()` so subsequent reads fail
3. **Check**: Call `get_note()` — if note is nullified, read fails → key is disabled

```noir
// Enable key
storage.enabled_keys.at(key_id).initialize(BoolNote { boolean: true });

// Disable key (nullifies the note) — not implemented in the alpha account
let (note, hash) = get_note(context, storage_slot);
destroy_note_unsafe(context, note, hash);

// Check if enabled (in validate_normal)
let is_enabled = storage.enabled_keys.at(key_id).get_note().boolean;  // Fails if nullified
```

> In the alpha account, `validate_normal` performs exactly the "check" step —
> `storage.enabled_keys.at(key_id).get_note().boolean` (`main.nr:208`) — and the "disable" step is
> absent (there is `enable_key`, no `disable_key`). The analysis below explains that decision.

This pattern assumes that `get_note()` fails after nullification because the PXE does not return
nullified notes. Read requests do not enforce that condition.

### Read requests do not check nullification

`SinglePrivateImmutable.get_note()` does not emit a nullifier; it only produces a read request:

```noir
pub fn get_note(self) -> Note {
    let retrieved_note = get_note(self.context, Option::none(), self.storage_slot).0;
    retrieved_note.note  // Returns without emitting a nullifier
}
```

The read request proves note hash membership, but:

- **The note hash remains in the tree permanently** (even after nullification via `destroy_note_unsafe`)
- **The kernel checks only membership** in the note hash tree, not the nullifier tree
- **PXE filters nullified notes**, but an attacker with a modified or stale PXE can bypass this
- **A stale note can be used to produce a valid proof**

### Attack Scenario 1: Stale Read with Compromised Keys

```
1. User enables signing key A (creates an enabled_keys note keyed by key_id)
2. User disables signing key A (nullifies note via destroy_note_unsafe)
3. Attacker has:
   - User's ivsk (to decrypt old note)
   - The (revoked) passkey for key A (to sign transactions)
   - A malicious/stale PXE that ignores nullification status
4. Attacker can:
   - Produce a valid read request because the note hash remains in the tree
   - Sign with the revoked passkey
   - Bypass the disable mechanism
```

> This scenario presumes a *disable* feature exists. The alpha account has none — keys are
> append-only, so the interface does not claim that revocation occurred. This scenario explains why
> the design rejected key disabling.

### Attack Scenario 2: Compromised Authenticator Module — eliminated by the alpha (non-modular) account

This scenario only existed in the **modular** design and is **no longer applicable** to the alpha
account. It is documented here because removing it was one reason for selecting the non-modular
design.

In the modular design, signature verification was delegated to an **external authenticator module
contract**. That external contract created the risk: if it was maliciously upgraded, its `validate()`
could be made to return `true` for any input, letting an attacker transact **without the user's
signing key** (needing only `ivsk` + a stale PXE to pass the `enabled_*` check):

```noir
// Modular design: a malicious upgrade to the external authenticator module
fn validate(outer_hash: Field) -> bool {
    true  // Bypasses all signature checks
}
```

| Requirement               | Scenario 1    | Modular Scenario 2 |
| ------------------------- | ------------- | ------------------ |
| User's ivsk               | Required      | Required           |
| User's signing key        | Required      | Not needed         |
| Compromised module        | Not needed    | Required           |

**The alpha account removes this attack class.** Signature verification is **inline** in the account
contract (`verify_webauthn_p256`, called from `validate_normal`/`validate_setup` —
[`webauthn.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/webauthn.nr),
`main.nr:201-243`). There is no external, separately-upgradeable module whose `validate()` an
attacker could subvert: authorizing a normal/setup app-payload transaction requires a valid P-256
signature over the payload. (Recovery and cancel are authenticated separately by **master-key
knowledge**, not by a passkey or any upgradeable module — see [`README.md`](./README.md#recovery) —
so they introduce no module-upgrade surface either.) This is a concrete instance of the broader
"fewer contracts and less control-plane state = smaller soundness-attack surface" rationale behind
the non-modular alpha design (see [`README.md`](./README.md#the-alpha-account)).

### Remaining stale-read risk

For Scenario 1, the defense depends on the PXE using current chain state. The contract does not
enforce that the note has not been nullified.

A "disable" action would appear to revoke the key, but an attacker with `ivsk` could bypass it with
a stale read. The alpha account therefore omits the action.

---

## The Nullifier Query Privacy Leak

### PXE note synchronization

The PXE (Private eXecution Environment) has a background sync process:

```typescript
// pxe_oracle_interface.ts
public async syncNoteNullifiers(contractAddress: AztecAddress) {
    const contractNotes = await this.noteDataProvider.getNotes({ contractAddress });
    const nullifiersToCheck = contractNotes.map(note => note.siloedNullifier);

    // QUERIES THE NODE with specific nullifiers
    const nullifierIndexes = await this.aztecNode.findLeavesIndexes(
        syncedBlockNumber,
        MerkleTreeId.NULLIFIER_TREE,
        nullifiersToCheck
    );
}
```

### The Privacy Leak

When the PXE queries the node for nullifiers:

- **The nullifiers themselves are public** (on-chain in nullifier tree)
- **Revealed data**: The specific nullifiers that the PXE queries
- **Effect**: The node operator can associate repeated queries for a nullifier with one client

### Transaction Linkability

For account contracts:

- Every transaction runs `validate_normal`
- Which reads `enabled_keys.at(key_id).get_note()` (`main.nr:208`)
- PXE syncs and queries for this note's nullifier
- Node sees repeated queries for the same nullifier
- **Transactions from the same account can be linked** (though account address isn't revealed)

### Comparison to Public State

| Approach                       | What's Leaked            | Who Can See        |
| ------------------------------ | ------------------------ | ------------------ |
| Public state (`PublicMutable`) | Actual config values     | Everyone on-chain  |
| Private state + PXE sync       | Nullifier query patterns | Node operator only |

Private state reveals less than public state, but the queries still reveal metadata.

### Potential Mitigation: PXE Caching

For user-controlled states like `enabled_keys`, the nullifier query leak can be mitigated
by modifying the PXE:

1. **Cache nullifier status locally**: Don't repeatedly query the node for the same nullifiers
2. **User-triggered sync**: Instead of every transaction simulation, only fetch nullifier status
   when the user explicitly:
   - Enrolls a new key (`enable_key` / recovery)
   - Switches devices
   - Requests a refresh

This is valid because:

- The user controls when their `enabled_keys` state changes (only `enable_key` and the recovery
  paths mutate it; the alpha account has no `disable_key`, so an enabled key's note is never
  nullified)
- Enrollment is monotonic (keys are only added), so cached "enabled" status doesn't go stale
- No external state change can disable a key, so the PXE does not need to verify the same status for
  every transaction

---

## Key Hierarchy and Attack Surface

### Aztec Key Derivation

From the master secret key:

- `ivsk` - Incoming Viewing Secret Key (decrypt incoming notes)
- `ovsk` - Outgoing Viewing Secret Key (decrypt outgoing notes)
- `nsk` - Nullifier Secret Key (compute nullifiers)
- `tsk` - Tagging Secret Key (note tagging)

### Key capabilities

| Key        | Can Decrypt Notes? | Can Read Notes? | Can Nullify Notes? | Can Create Notes? |
| ---------- | ------------------ | --------------- | ------------------ | ----------------- |
| ivsk only  | Yes                | Yes (if in PXE) | No                 | No                |
| nsk only   | No                 | No              | Yes (can compute)  | No                |
| ivsk + nsk | Yes                | Yes             | Yes                | Yes               |

### Operations that require `nsk`

| Operation                           | Requires nsk? | Why                            |
| ----------------------------------- | ------------- | ------------------------------ |
| `SinglePrivateImmutable.get_note()` | No            | Read request only              |
| `PrivateMutable.get_note()`         | Yes           | Emits nullifier                |
| `initialize()` any state var        | Yes           | Emits initialization nullifier |
| `destroy_note_unsafe()`             | Yes           | Emits note nullifier           |
| Token transfers                     | Yes           | Must nullify sender's notes    |
| Public function calls               | No            | Public execution               |

---

## Threat Model for Account Control-Plane State

### Stakeholders for account state

For `enabled_keys` (and similar account-internal state):

> "Who has a vested interest in the correctness/freshness of this state?"

From Mike (Aztec):

> "If there aren't other people who have a vested interest in the state variable's correctness, then
> it's unlikely to be something that needs to be tracked by a smart contract."

### Comparison: Token Balance vs Account Auth State

| State          | Stakeholders                   | Requires current state?                    |
| -------------- | ------------------------------ | ------------------------------------------ |
| Token balance  | Sender, recipient, other users | Yes; other users rely on its correctness  |
| `enabled_keys` | Account owner with `nsk`       | Conditional; see the analysis below       |

### Components that require current state

| Scenario              | Affected party     | Current-state requirement                         |
| --------------------- | ------------------ | ------------------------------------------------- |
| User transfers tokens | Recipient          | Uses token balance, not account configuration     |
| User signs an authwit | Consumer contract  | Verifies the signature, not account internals     |
| Multi-sig wallet      | Other signers      | Each signer controls a separate account           |
| Social recovery       | Guardians          | Each guardian interacts through a separate account |
| Protocol fees         | Sequencer/protocol | Requires a valid transaction, not account configuration |

### Attack scenarios

**Scenario: Attacker has only signing key (ECDSA)**

- Cannot decrypt notes without `ivsk`.
- Cannot build a proof witness.
- **Result:** Cannot construct a transaction proof.

**If the attacker also obtains the note content**

Even if an attacker obtains the raw note content (e.g., from a database leak), they still cannot
produce a valid proof because:

1. **Note hash preimage includes hidden values**: The note hash is computed from:

   - Note content (the `BoolNote` struct)
   - Storage slot
   - Randomness (injected by kernel)
   - Contract address
   - Nonce

2. **Randomness is not stored in the note**: It's derived/injected during note creation and needed
   to compute the correct note hash for the read request.

3. **The PXE stores this metadata**: Without access to the PXE database (which requires account keys
   to sync), the attacker can't reconstruct the full note hash.

Even with note content, an attacker without `ivsk` cannot sync and decrypt notes into a PXE or
produce the correct `note_hash_read_request`.

**Scenario: Attacker has ivsk + signing key (no nsk)**

- Can decrypt notes.
- May produce a read request for an old note.
- Cannot transfer or spend private notes because these operations require `nsk`.
- Can call public functions only.
- **Result:** Limited to available public actions.

**Scenario: Attacker has ivsk + nsk + signing key**

- The account is fully compromised.
- The attacker can perform any action available to the user.
- A disable mechanism cannot mitigate this compromise.

### Required capabilities

The "stale read" attack requires:

1. Access to old note content (requires ivsk)
2. Signing capability (requires signing key)
3. Something valuable to do after bypassing the check

But:

- Most valuable operations (transfers, state changes) require nsk
- If attacker has nsk, they've fully compromised the account anyway
- A hypothetical "disable key" feature would target the "signing key leaked, nsk safe" scenario
- In that scenario, the attacker can't produce proofs anyway (no ivsk/nsk) — which is why disable
  provides little protection, so the alpha account omits it

### Expected distribution of account `ivsk`

- App-siloed ivsks (for tokens, DeFi, etc.) might be shared with auditors/services
- Account contract ivsk is unlikely to be shared separately
- If master secret is compromised, attacker has everything anyway

---

## Conclusion and Recommendations

### Tradeoffs

| Approach                             | Data Integrity          | Privacy                 | Cost   |
| ------------------------------------ | ----------------------- | ----------------------- | ------ |
| `SinglePrivateImmutable` (read-only) | Stale reads possible    | Nullifier query leak    | Low    |
| `PrivateMutable` (nullify on read)   | Current state guaranteed | Nullifier query leak   | High   |
| Public state                         | Current state guaranteed | Visible on-chain       | Medium |

### Recommendation for `enabled_keys`

The analysis supports using `SinglePrivateImmutable` for these reasons:

1. **Stale read attack is limited**: Requires ivsk + signing key, but without nsk the attacker can
   only call public functions (limited value)

2. **No external stakeholders**: Only the account owner (who has nsk) cares about
   `enabled_keys` freshness

3. **Key compromise scenarios**:

   - Signing key only → can't produce proofs anyway
   - Full compromise (all keys) → "disable" can't help

4. **Account ivsk unlikely to be shared**: Unlike app ivsks, account ivsk has no reason to be shared
   with third parties

---

## Decision: no key disabling

Because private execution cannot prove nullifier non-membership, the design **removes the disable
feature entirely** rather than provide a control that an attacker could bypass.

### Rationale

Verifying that a key is enabled requires proving that its disable nullifier does not exist. Private
execution cannot prove that condition. An attacker with the required key material and stale private
state could therefore bypass a disable action.

### Supported operations

Supported:

- Multiple signing keys (passkeys) per account
- Adding new keys at any time (`enable_key` or recovery)

Not supported:

- Disabling or revoking keys

### Security Model

| Attacker Has             | What They Can Do                                           | Severity    |
| ------------------------ | ---------------------------------------------------------- | ----------- |
| Signing key only         | Sign messages, but can't construct proofs (no note access) | Low         |
| Signing key + ivsk       | Sign + find notes, construct proofs, but can't nullify     | Medium      |
| Signing key + ivsk + nsk | Full control over account                                  | Critical    |

**Constraint:** Without `nsk`, an attacker cannot spend funds or perform any action requiring
nullification. The damage is limited to:

- Calling public functions as the user (voting, public state interactions)
- Creating new notes (spam/griefing)
- Potential reputation damage if account is tied to identity

### User documentation requirements

User documentation must state:

1. **Never share the account's ivsk (nor app-siloed ivsks)**

   - Unlike app ivsks (for tokens, DEXs), the account ivsk gives attackers the ability to read
     `enabled_keys` state and construct proofs
   - Treat the account ivsk with the same care as a seed phrase

2. **Minimize public executions**

   - Public function calls leak privacy and expand the attack surface
   - Wallet UI should show a warning popup before any public method call: _"This action will be
     visible on-chain and may leak privacy. Continue?"_
   - Design apps to use private execution wherever possible (e.g., auto-shielding)

3. **Full account migration on incident**

   - If a signing key (passkey) is compromised, the user must migrate the entire account
   - No partial recovery is possible
   - Create new account → transfer all assets → abandon old account
   - This is similar to seed phrase compromise in traditional wallets

### Required Testing

> **Status: not yet built.** None of the five tests below currently exists in
> `packages/contracts` or `packages/sdk/test`. These tests are requirements, not current coverage.

The required tests must verify the capability boundaries provided by `ivsk` and `nsk`:

```
Test Suite: Key Compromise Scenarios
├── test_signing_key_only_cannot_construct_proof()
│   └── Verify: attacker with only signing key cannot execute any transaction
├── test_signing_key_plus_ivsk_cannot_spend()
│   └── Verify: attacker can construct proofs but token transfers fail (no nsk)
├── test_signing_key_plus_ivsk_public_function_access()
│   └── Verify: attacker can call public functions (document this risk)
├── test_invalid_p256_signature_rejected()
│   └── Verify: inline verify_webauthn_p256 rejects any tx without a valid passkey signature
│       (replaces the modular-era "malicious authenticator upgrade" test — there is no
│        external module to subvert)
└── test_full_compromise_vs_partial()
    └── Verify: clear difference in capabilities between partial and full key compromise
```

### User-Facing Documentation

```markdown
## Signing Key Security

Obsidion accounts support multiple signing keys (passkeys).
**Disabling or revoking keys is not supported** because private execution cannot prove that a
disable nullifier does not exist.

### If You Suspect Compromise

**Your funds are safe if the attacker doesn't have your nullifier secret key (nsk).**

However, you should immediately:

1. Create a new Obsidion account
2. Transfer all assets to the new account
3. Stop using the compromised account

### Key Hierarchy

| Key                      | If Compromised Alone                      | Action              |
| ------------------------ | ----------------------------------------- | ------------------- |
| Signing key              | Cannot do damage (can't construct proofs) | Rotate if possible  |
| Signing key + ivsk       | Limited damage (can't spend funds)        | Migrate account     |
| All keys (including nsk) | Full control                              | Migrate immediately |

Never share your account's `ivsk` with another person or application. Unlike app-specific
viewing keys, your account's viewing key enables attackers to construct proofs against your
`enabled_keys` state.
```

### Effects of the decision

1. **Accurate controls**: The UI does not provide a disable action that an attacker with stale
   private state could bypass.

2. **Defense in depth**: Key hierarchy (signing key → ivsk → nsk) provides meaningful security
   layers

3. **Migration requirement**: Full key compromise requires moving assets to a new account, as it
   does after seed-phrase compromise in other wallets.

4. **Simplicity**: Fewer code paths, fewer potential bugs, and simpler behavior for users

---

## References

- [README.md](./README.md) — the unified Obsidion account reference (current `enabled_keys` model,
  inline P-256 verification, the "alpha" non-modular rationale)
- [`alpha_account/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/main.nr)
  — `enabled_keys` storage (`:50-54`), `validate_normal` (`:152-168`), inline verification
- [Aztec Documentation](https://docs.aztec.network/)
- `aztec-nr/aztec/src/state_vars/private_mutable.nr` - PrivateMutable implementation
- `aztec-nr/aztec/src/state_vars/single_private_immutable.nr` - SinglePrivateImmutable
  implementation
- `pxe/src/contract_function_simulator/pxe_oracle_interface.ts` - PXE sync logic
- Discord discussions with Mike (Aztec team) on private state semantics
