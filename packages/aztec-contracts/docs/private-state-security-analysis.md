# Private State Security Analysis for Account Contracts

This document analyzes the security and privacy implications of using private state variables
(specifically `SinglePrivateImmutable`) for account contract control-plane state like
`enabled_authenticators`. It summarizes an in-depth discussion about Aztec's private execution
model, data integrity guarantees, and threat models.

**Audience**: Obsidion account maintainers, Aztec developers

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

When you "delete" private state, you don't remove the note hash—you add a nullifier that marks it as
spent.

### State Variable Types

| Type                     | Read Pattern               | Write Pattern             | Use Case                |
| ------------------------ | -------------------------- | ------------------------- | ----------------------- |
| `SinglePrivateImmutable` | Read-only (no nullifier)   | Initialize once           | Config, permanent state |
| `PrivateImmutable`       | Read-only (no nullifier)   | Initialize once per owner | Per-user config         |
| `PrivateMutable`         | Nullify + recreate on read | Nullify + create          | Mutable private state   |
| `PublicMutable`          | Direct read                | Direct write              | Public state            |

### What Can Be Proven (Constrained)

| Proof Type               | Constrained? | Mechanism                                 |
| ------------------------ | ------------ | ----------------------------------------- |
| Note exists              | ✅ Yes       | Merkle membership proof in note hash tree |
| Nullifier exists         | ✅ Yes       | Merkle membership proof in nullifier tree |
| Nullifier does NOT exist | ❌ No        | See explanation below                     |

**Key insight**: You cannot constrain "this nullifier doesn't exist" for two reasons:

1. **ZK circuits can't prove failure**: A membership proof works by providing a valid Merkle path.
   If the nullifier doesn't exist, you can't provide a path. But the circuit can't distinguish
   between "nullifier doesn't exist" and "prover chose not to provide a valid path." There's no
   "try-catch" in ZK circuits—you can only constrain what you CAN prove, not what you CAN'T find.

2. **Tree changes between proof and inclusion**: Even if you could prove non-membership at block N,
   by the time your transaction is included (block N+k), someone else might have added that
   nullifier. Your "doesn't exist" proof becomes stale.

### Why Membership Proofs Work But Non-Membership Doesn't

**Membership proof (nullifier EXISTS)** — NOT affected by staleness:

```
Block N: You prove nullifier X exists (membership proof)
Block N+1: More nullifiers added to tree
Block N+5: Your tx included

Still valid! Because:
- Nullifier tree is APPEND-ONLY (nullifiers never removed)
- Nullifier X was in tree at block N
- Nullifier X is STILL in tree at block N+5
- Your historical proof remains valid
```

**Non-membership proof (nullifier DOESN'T exist)** — IS affected by staleness:

```
Block N: You prove nullifier X doesn't exist
Block N+1: Someone else emits nullifier X
Block N+5: Your tx included

INVALID! Because:
- You proved "X doesn't exist" at block N
- But X was added at block N+1
- By block N+5, X exists
- Your proof is stale/wrong
```

### How `push_nullifier_read_request` Works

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
   - Nullifier EXISTS → Kernel produces valid proof → Constraint satisfied → TX proceeds ✅
   - Nullifier DOESN'T exist → Kernel can't produce proof → Constraint fails → TX fails ❌

So "proving EXISTS" works via "transaction fails if it doesn't exist" — not by returning true/false.

### Why We Need Non-Membership for Authenticators

For `enabled_authenticators`, we want to verify: **"Is this authenticator ENABLED?"**

The state model:

```
Enable:  Create note with boolean=true
Disable: Nullify that note (emit its nullifier)

"Enabled"  = Note exists AND Nullifier DOESN'T exist
"Disabled" = Note exists AND Nullifier EXISTS
```

To prove **"authenticator is ENABLED"**, we need:

```
1. Note exists           → ✅ CAN prove (push_note_hash_read_request)
2. Nullifier DOESN'T exist → ❌ CANNOT prove (non-membership impossible)
```

We can only prove HALF of what we need! Nullifier membership (`push_nullifier_read_request`) proves
the OPPOSITE — that something IS disabled, not that it ISN'T.

**The only workarounds**:

1. **Public check**: Public execution CAN verify non-membership (indexed Merkle tree)
2. **Emit nullifier**: Instead of proving non-existence, EMIT the nullifier — if it already exists,
   collision occurs and TX fails. This is the `PrivateMutable` pattern.

---

## The Data Integrity Problem

### The "Stale Read" Attack

From a Discord discussion with Mike (Aztec team):

> Suppose the historic sequence of values within a note changed over time from 1 to 2 to 3. To
> change from 1 to 2, the note containing 1 was nullified. To change from 2 to 3, the note
> containing 2 was nullified. If the user reads a note for this state variable without nullifying
> it, the user can "lie" and claim the current note is 1 or 2. But that's not the current state;
> it's 3.

### How `PrivateMutable` Solves This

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

This is expensive but guarantees freshness.

### The "Nullifiable Private Immutable" Pattern

For account control-plane state like `enabled_authenticators`, we want:

1. **Enable**: Create a `SinglePrivateImmutable<BoolNote>` with `boolean = true`
2. **Disable**: Nullify the note using `destroy_note_unsafe()` so subsequent reads fail
3. **Check**: Call `get_note()` — if note is nullified, read fails → authenticator is disabled

```noir
// Enable authenticator
storage.enabled_authenticators.at(key).initialize(BoolNote { boolean: true });

// Disable authenticator (nullifies the note)
let (note, hash) = get_note(context, storage_slot);
destroy_note_unsafe(context, note, hash);

// Check if enabled (in is_valid_impl)
let is_enabled = storage.enabled_authenticators.at(key).get_note().boolean;  // Fails if nullified
```

The idea is that once nullified, `get_note()` should fail because the PXE won't return nullified
notes. But there's a problem...

### The Problem: Read Requests Don't Check Nullification

`SinglePrivateImmutable.get_note()` does NOT emit a nullifier—it only produces a read request:

```noir
pub fn get_note(self) -> Note {
    let retrieved_note = get_note(self.context, Option::none(), self.storage_slot).0;
    retrieved_note.note  // Just returns, no nullifier emitted
}
```

The read request proves note hash membership, but:

- **Note hash exists in tree forever** (even after nullification via `destroy_note_unsafe`)
- **Kernel only checks membership** in note hash tree, NOT nullifier tree
- **PXE filters nullified notes**... but an attacker with a malicious/stale PXE can bypass this
- **A stale note can be used to produce a valid proof**

### Attack Scenario 1: Stale Read with Compromised Keys

```
1. User enables authenticator A (creates enabled_authenticators note)
2. User disables authenticator A (nullifies note via destroy_note_unsafe)
3. Attacker has:
   - User's ivsk (to decrypt old note)
   - User's signing key (to sign transactions)
   - A malicious/stale PXE that ignores nullification status
4. Attacker can:
   - Produce a valid read request (note hash still exists in tree!)
   - Sign with the compromised signing key
   - Bypass the disable mechanism
```

### Attack Scenario 2: Compromised Authenticator Module (More Severe)

```
1. User enables authenticator A (creates enabled_authenticators note)
2. User disables authenticator A (nullifies note) - maybe suspects issues
3. Authenticator A gets hacked/maliciously upgraded
4. Attacker has:
   - User's ivsk (to decrypt old enabled note)
   - Control of authenticator A (can make validate() return true)
   - A malicious/stale PXE
5. Attacker can:
   - Use stale PXE to pass enabled_authenticators check
   - Compromised authenticator's validate() returns true for ANY input
   - Execute transactions WITHOUT the user's signing key!
```

**Why Scenario 2 is more severe:**

| Requirement               | Scenario 1    | Scenario 2    |
| ------------------------- | ------------- | ------------- |
| User's ivsk               | ✅ Required   | ✅ Required   |
| User's signing key        | ✅ Required   | ❌ NOT needed |
| Compromised authenticator | ❌ Not needed | ✅ Required   |

In Scenario 2, the compromised authenticator can simply return `true`:

```noir
// Malicious upgrade to authenticator A
fn validate(outer_hash: Field) -> bool {
    true  // Bypass all signature checks!
}
```

### The Core Problem

The defense relies entirely on the PXE being honest and synced. There's no on-chain enforcement that
the note hasn't been nullified.

**The user's "disable" action provides a false sense of security** — it appears to revoke the
authenticator, but an attacker with ivsk can bypass this entirely using the stale read attack.

---

## The Nullifier Query Privacy Leak

### How PXE Syncs Notes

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
- **What's revealed**: Which specific nullifiers your PXE is interested in
- **Implication**: Node operator can see "this client keeps asking about nullifier N"

### Transaction Linkability

For account contracts:

- Every transaction calls `is_valid_impl`
- Which reads `enabled_authenticators.at(key).get_note()`
- PXE syncs and queries for this note's nullifier
- Node sees repeated queries for the same nullifier
- **Transactions from the same account can be linked** (though account address isn't revealed)

### Comparison to Public State

| Approach                       | What's Leaked            | Who Can See        |
| ------------------------------ | ------------------------ | ------------------ |
| Public state (`PublicMutable`) | Actual config values     | Everyone on-chain  |
| Private state + PXE sync       | Nullifier query patterns | Node operator only |

Private state is still better for privacy, but there's a metadata leak.

### Potential Mitigation: PXE Caching

For user-controlled states like `enabled_authenticators`, the nullifier query leak can be mitigated
by modifying the PXE:

1. **Cache nullifier status locally**: Don't repeatedly query the node for the same nullifiers
2. **User-triggered sync**: Instead of every transaction simulation, only fetch nullifier status
   when the user explicitly:
   - Disables an authenticator
   - Switches devices
   - Requests a refresh

This works because:

- The user controls when nullification happens (only they can call `disable_authenticator`)
- Nullification is one-way (no re-enable), so once disabled, no need to re-check
- The user knows their own state—no need to verify against the node repeatedly

---

## Key Hierarchy and Attack Surface

### Aztec Key Derivation

From the master secret key:

- `ivsk` - Incoming Viewing Secret Key (decrypt incoming notes)
- `ovsk` - Outgoing Viewing Secret Key (decrypt outgoing notes)
- `nsk` - Nullifier Secret Key (compute nullifiers)
- `tsk` - Tagging Secret Key (note tagging)

### What Each Key Enables

| Key        | Can Decrypt Notes? | Can Read Notes? | Can Nullify Notes? | Can Create Notes? |
| ---------- | ------------------ | --------------- | ------------------ | ----------------- |
| ivsk only  | ✅                 | ✅ (if in PXE)  | ❌                 | ❌                |
| nsk only   | ❌                 | ❌              | ✅ (can compute)   | ❌                |
| ivsk + nsk | ✅                 | ✅              | ✅                 | ✅                |

### What Operations Require nsk

| Operation                           | Requires nsk? | Why                            |
| ----------------------------------- | ------------- | ------------------------------ |
| `SinglePrivateImmutable.get_note()` | ❌ No         | Just read request              |
| `PrivateMutable.get_note()`         | ✅ Yes        | Emits nullifier                |
| `initialize()` any state var        | ✅ Yes        | Emits initialization nullifier |
| `destroy_note_unsafe()`             | ✅ Yes        | Emits note nullifier           |
| Token transfers                     | ✅ Yes        | Must nullify sender's notes    |
| Public function calls               | ❌ No         | Public execution               |

---

## Threat Model for Account Control-Plane State

### The Key Question

For `enabled_authenticators` (and similar account-internal state):

> "Who has a vested interest in the correctness/freshness of this state?"

From Mike (Aztec):

> "If there aren't other people who have a vested interest in the state variable's correctness, then
> it's unlikely to be something that needs to be tracked by a smart contract."

### Comparison: Token Balance vs Account Auth State

| State                    | Stakeholders                     | Freshness Critical?                 |
| ------------------------ | -------------------------------- | ----------------------------------- |
| Token balance            | Sender, recipient, other users   | ✅ Yes - others rely on correctness |
| `enabled_authenticators` | Only account owner (who has nsk) | ⚠️ Nuanced                          |

### Who cares freshness?

| Scenario              | Who Might Care?    | Do They Care About Freshness?                          |
| --------------------- | ------------------ | ------------------------------------------------------ |
| User transfers tokens | Recipient          | No - they care about token balance, not account config |
| User signs an authwit | Consumer contract  | They verify signature, not account internals           |
| Multi-sig wallet      | Other signers      | Each controls their own account                        |
| Social recovery       | Guardians          | They interact via their own accounts                   |
| Protocol fees         | Sequencer/protocol | They care about valid tx, not account config           |

### Attack Scenario Analysis

**Scenario: Attacker has only signing key (ECDSA)**

- ❌ Can't decrypt notes (no ivsk)
- ❌ Can't build proof witness
- **Attack fails** - regardless of freshness check

**What if they also have the note content somehow?**

Even if an attacker obtains the raw note content (e.g., from a database leak), they still can't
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

So even with note content, without ivsk to properly sync/decrypt notes into a PXE, the attacker
can't produce the correct `note_hash_read_request`.

**Scenario: Attacker has ivsk + signing key (no nsk)**

- ✅ Can decrypt notes
- ✅ Can potentially produce read request for old note
- ❌ Can't do useful private operations (transfers need nsk)
- ⚠️ Can only call public functions
- **Limited attack** - depends on valuable public actions

**Scenario: Attacker has ivsk + nsk + signing key**

- ✅ Full account compromise
- ✅ Can do anything the user can
- **User has lost everything** - "disable" mechanism is moot

### Key Insight

The "stale read" attack requires:

1. Access to old note content (requires ivsk)
2. Signing capability (requires signing key)
3. Something valuable to do after bypassing the check

But:

- Most valuable operations (transfers, state changes) require nsk
- If attacker has nsk, they've fully compromised the account anyway
- The "disable authenticator" feature protects against "signing key leaked, nsk safe" scenario
- In that scenario, attacker can't produce proofs anyway (no ivsk/nsk)

### Is Account ivsk Likely to Be Shared?

- App-siloed ivsks (for tokens, DeFi, etc.) might be shared with auditors/services
- Account contract ivsk is unlikely to be shared separately
- If master secret is compromised, attacker has everything anyway

---

## Conclusion and Recommendations

### Summary of Tradeoffs

| Approach                             | Data Integrity          | Privacy                 | Cost   |
| ------------------------------------ | ----------------------- | ----------------------- | ------ |
| `SinglePrivateImmutable` (read-only) | ⚠️ Stale reads possible | ⚠️ Nullifier query leak | Low    |
| `PrivateMutable` (nullify on read)   | ✅ Guaranteed fresh     | ⚠️ Nullifier query leak | High   |
| Public state                         | ✅ Guaranteed fresh     | ❌ On-chain visible     | Medium |

### Recommendation for `enabled_authenticators`

**Using `SinglePrivateImmutable` is probably acceptable** because:

1. **Stale read attack is limited**: Requires ivsk + signing key, but without nsk the attacker can
   only call public functions (limited value)

2. **No external stakeholders**: Only the account owner (who has nsk) cares about
   `enabled_authenticators` freshness

3. **Key compromise scenarios**:

   - Signing key only → can't produce proofs anyway
   - Full compromise (all keys) → "disable" can't help

4. **Account ivsk unlikely to be shared**: Unlike app ivsks, account ivsk has no reason to be shared
   with third parties

### Open Questions

1. Are there any public functions that would be valuable for an attacker to call using a "disabled"
   authenticator? => public token balance? but our wallet will be designed to have user have public
   balance by auto-shielding. some registration at identity/email? voting? what if the account is
   admin of a important contract ( admin methods are typically public )?

2. Should we document the theoretical attack and explicitly accept the risk?

3. For high-security accounts, should we offer a `PrivateMutable` option (expensive but guaranteed
   fresh)?

---

## References

- [Aztec Documentation](https://docs.aztec.network/)
- `aztec-nr/aztec/src/state_vars/private_mutable.nr` - PrivateMutable implementation
- `aztec-nr/aztec/src/state_vars/single_private_immutable.nr` - SinglePrivateImmutable
  implementation
- `pxe/src/contract_function_simulator/pxe_oracle_interface.ts` - PXE sync logic
- Discord discussions with Mike (Aztec team) on private state semantics
