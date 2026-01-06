Let me trace through the full call stack to show you where the nullifier check happens:

[2 tools called]

Now let me find the TypeScript/PXE side where the actual filtering happens:

[1 tool called]

Now I can show you the complete stack trace of how "Failed to get a note" happens when a note is
nullified:

## Full Stack Trace

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ NOIR SIDE (Constrained/Unconstrained)                                        │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  1. get_note() [note_getter.nr:79-92]                                       │
│     │                                                                        │
│     └──► view_note() [unconstrained, note_getter.nr:233-259]                │
│          │                                                                   │
│          │   Calls oracle with NoteStatus.ACTIVE (hardcoded!)               │
│          │                                                                   │
│          └──► oracle::notes::get_notes() [notes.nr:124-196]                 │
│               │                                                              │
│               │   Passes `status: u8` to the oracle                         │
│               │                                                              │
│               └──► #[oracle(utilityGetNotes)] get_notes_oracle()            │
│                    │                                                         │
│                    │   ══════ CROSSES TO PXE (TypeScript) ══════            │
│                    ▼                                                         │
└─────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│ PXE SIDE (TypeScript)                                                        │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  2. utilityGetNotes() [utility_execution_oracle.ts:185-222]                 │
│     │                                                                        │
│     └──► executionDataProvider.getNotes(..., status, ...)                   │
│          │                                                                   │
│          └──► pxe_oracle_interface.ts → noteDataProvider.getNotes()         │
│                                                                              │
│  3. NoteDataProvider.getNotes() [note_data_provider.ts:232-336]             │
│     │                                                                        │
│     │   filter.status defaults to NoteStatus.ACTIVE                         │
│     │                                                                        │
│     ├── Gets activeNoteIds from #notes store                                │
│     │                                                                        │
│     └── IF status === ACTIVE_OR_NULLIFIED:                                  │
│         │   ALSO includes notes from #nullifiedNotes store                  │
│         │                                                                   │
│         └── Lines 274-296: Adds nullified notes to candidates               │
│                                                                              │
│     Returns: [] (empty array if note was nullified and status=ACTIVE)       │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│ BACK TO NOIR                                                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  4. view_note() receives empty result                                       │
│     │                                                                        │
│     └──► opt_notes[0].expect(f"Failed to get a note")  ← FAILS HERE!       │
│                                                                              │
│          Line 258 in note_getter.nr                                         │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Key Code Locations

### 1. Where status is hardcoded (Noir):

```233:241:noir-projects/aztec-nr/aztec/src/note/note_getter.nr
pub unconstrained fn view_note<Note>(
    owner: Option<AztecAddress>,
    storage_slot: Field,
) -> RetrievedNote<Note>
where
    Note: NoteType + Packable,
{
    // ...
        NoteStatus.ACTIVE,  // ← HARDCODED - won't return nullified notes
```

### 2. Where the PXE filters by status (TypeScript):

```274:296:yarn-project/pxe/src/storage/note_data_provider/note_data_provider.ts
    // If status is ACTIVE_OR_NULLIFIED we add nullified notes as candidates on top of the default active ones.
    if (filter.status === NoteStatus.ACTIVE_OR_NULLIFIED) {
      const nullifiedIds = filter.storageSlot
        ? await toArray(this.#nullifiedNotesByStorageSlot.getValuesAsync(filter.storageSlot.toString()))
        : await toArray(this.#nullifiedNotesByContract.getValuesAsync(filter.contractAddress.toString()));
      // ... includes nullified notes
    }
    // Otherwise (ACTIVE only): nullified notes are NOT included
```

### 3. How notes get marked as nullified:

```942:988:yarn-project/pxe/src/contract_function_simulator/pxe_oracle_interface.ts
  public async syncNoteNullifiers(contractAddress: AztecAddress) {
    // Fetches notes and checks which nullifiers exist in the nullifier tree
    const nullifierIndexes = await this.aztecNode.findLeavesIndexes(
      syncedBlockNumber,
      MerkleTreeId.NULLIFIER_TREE,
      nullifiersToCheck
    );
    // Moves notes from active → nullified storage
    const nullifiedNotes = await this.noteDataProvider.applyNullifiers(foundNullifiers);
  }
```

## Summary

The nullifier check happens **in the PXE**, not in the Noir circuit:

1. **PXE stores notes in two buckets**: `#notes` (active) and `#nullifiedNotes`
2. **`syncNoteNullifiers()`** periodically checks the on-chain nullifier tree and moves notes
   between buckets
3. When you call `view_note()` with `NoteStatus.ACTIVE`, it only queries `#notes`
4. When you call with `NoteStatus.ACTIVE_OR_NULLIFIED`, it queries **both** buckets

This is why the error says "Failed to get a note" - the PXE simply doesn't return the note because
it's in the nullified bucket and you asked for ACTIVE only.

---

1. This will leak the nullifier to the world ( cuz it fetches from node ) ?

2. get_note of private immutable also always fetches the initialization nullifier from node too?

---

Great questions! Let me address both:

## 1. Does `syncNoteNullifiers` leak nullifiers?

**Short answer: No new information is leaked, but there's a metadata concern.**

Looking at the code:

```965:971:yarn-project/pxe/src/contract_function_simulator/pxe_oracle_interface.ts
    const nullifierIndexes = (
      await Promise.all(
        nullifierBatches.map(batch =>
          this.aztecNode.findLeavesIndexes(syncedBlockNumber, MerkleTreeId.NULLIFIER_TREE, batch),
        ),
      )
    ).flat();
```

- **The nullifiers themselves are already public** - once a transaction is included in a block, its
  nullifiers are in the public nullifier tree on L1/L2
- **What IS revealed to the node**: Which specific nullifiers your PXE is interested in (i.e., which
  notes you own)
- **Privacy implication**: An adversarial node operator could learn which nullifiers belong to your
  PXE, potentially linking your activity

**Mitigations:**

- Run your own node
- Use a trusted node
- Future: PIR (Private Information Retrieval) or similar techniques

## 2. Does `get_note` for PrivateImmutable fetch initialization nullifier?

**No, `get_note()` does NOT check the initialization nullifier.**

[1 tool called]

Here's what happens:

### `get_note()` - Does NOT query the node for nullifiers

```116:127:noir-projects/aztec-nr/aztec/src/state_vars/private_immutable.nr
    pub fn get_note(self) -> Note
    where
        Note: NoteType + NoteHash + Packable,
    {
        let storage_slot = self.storage_slot;
        let retrieved_note = get_note(self.context, Option::some(self.owner), storage_slot).0;
        // ...
        retrieved_note.note
    }
```

This just queries the **PXE's local note database** - no node query involved.

### `is_initialized()` - DOES query the node

```143:146:noir-projects/aztec-nr/aztec/src/state_vars/private_immutable.nr
    pub unconstrained fn is_initialized(self) -> bool {
        let nullifier = self.get_initialization_nullifier();
        check_nullifier_exists(nullifier)  // ← Queries the node!
    }
```

This calls `check_nullifier_exists` which queries the node's nullifier tree.

## Summary Table

| Operation                           | Queries Node? | What's Queried         |
| ----------------------------------- | ------------- | ---------------------- |
| `get_note()`                        | ❌ No         | PXE local note DB only |
| `is_initialized()`                  | ✅ Yes        | Node's nullifier tree  |
| `syncNoteNullifiers()` (background) | ✅ Yes        | Node's nullifier tree  |

## Privacy Implications

1. **`get_note()`** - Safe, no external queries
2. **`is_initialized()`** - Reveals to node that you're checking for a specific nullifier
3. **`check_nullifier_exists()`** - Same concern - reveals interest in specific nullifier

**The nullifier value itself isn't secret** (it's on-chain), but **the act of querying for it**
reveals your interest to the node operator. This is a common privacy/efficiency tradeoff in
blockchain systems.

If you need to check nullifier existence without revealing interest:

- Run your own node
- Sync the full nullifier tree locally (expensive)
- Future: Use PIR or oblivious queries

---

why does get_note() of private immutable try to find nullifiers even thought its not meant to be
nulliifed tho?

---

Great question! Let me clarify what's actually happening:

## `get_note()` itself does NOT query for nullifiers

Looking at the flow:

```116:127:noir-projects/aztec-nr/aztec/src/state_vars/private_immutable.nr
    pub fn get_note(self) -> Note {
        let storage_slot = self.storage_slot;
        let retrieved_note = get_note(self.context, Option::some(self.owner), storage_slot).0;
        retrieved_note.note
    }
```

This just queries the **PXE's local note database** - no node query. The `NoteStatus.ACTIVE` filter
happens locally.

## So where does the nullifier checking come from?

The PXE has a **background sync process** (`syncNoteNullifiers`) that periodically checks ALL
notes - including `PrivateImmutable` notes:

```942:981:yarn-project/pxe/src/contract_function_simulator/pxe_oracle_interface.ts
  public async syncNoteNullifiers(contractAddress: AztecAddress) {
    const contractNotes = await this.noteDataProvider.getNotes({ contractAddress });
    const nullifiersToCheck = contractNotes.map(note => note.siloedNullifier);
    // ... queries node for ALL notes' nullifiers
  }
```

## Why does the PXE store nullifiers for "immutable" notes?

**The PXE doesn't know the semantic meaning of notes!**

| What Noir knows              | What PXE knows          |
| ---------------------------- | ----------------------- |
| "This is a PrivateImmutable" | "This is a note"        |
| "Should never be nullified"  | "Has a nullifier field" |
| Semantic meaning             | Just data               |

When a note is created:

1. Every note has `compute_nullifier()` called (even immutable ones)
2. The PXE stores the pre-computed `siloedNullifier` for ALL notes
3. The background sync checks ALL nullifiers against the on-chain tree

## The "waste" for PrivateImmutable

For `PrivateImmutable` notes, the system:

- ✅ Stores the nullifier (wasted storage)
- ✅ Periodically checks if it's on-chain (wasted queries)
- ❌ Will never find it (by design)

This is a consequence of the **generic note infrastructure** - there's no special "immutable note"
type at the database level.

## Could this be optimized?

Theoretically yes - the PXE could have a flag like `isNullifiable: false` for immutable notes to
skip the sync. But this optimization doesn't exist today.

**TL;DR**: `get_note()` doesn't query for nullifiers, but the PXE's background sync does check all
notes' nullifiers regardless of whether they're semantically "immutable" - because the PXE treats
all notes the same way.
