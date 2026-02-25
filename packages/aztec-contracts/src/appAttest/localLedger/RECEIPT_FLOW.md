# Receipt Flow: Encrypted Private Events & Verification

This document describes how the Obsidion receipt system works as of the `v3.0.0-devnet.20251212` aztec-packages version. It serves as a reference for understanding and maintaining the system during future Aztec SDK version bumps.

---

## 1. End-to-end overview

```
Sender TS                Contract (Noir)             Recipient PXE           Recipient TS
──────────               ───────────────             ─────────────           ────────────
1. Precompute
   note_hash_inner
   (amount, receiptId,
    owner, slot, rand)

2. Build receipt payload
   sign with P256 key

3. Encode receipt into
   10 Fr fields (capsule)
        │
        └─► transfer_private_to_private(...)
              │
              ├─ _decrease_private_balance_with_change_randomness(sender, rand)
              │     └─ change note uses shared `rand` (same as recipient note)
              │        so sender can precompute changeNoteHashInner
              ├─ _increase_private_balance_with_randomness(recipient, rand)
              │     └─ create_and_deliver_note_with_randomness(...)
              │          └─ AES128::encrypt(note_plaintext, recipient)
              │          └─ emit_raw_note_log(encrypted_note)
              │
              ├─ capsules::load(contract_addr, receipt_id)
              │     → [Field; 10]
              │
              ├─ Build ReceiptEvent from capsule fields
              │
              └─ self.emit(receipt_event)
                   .deliver_to(recipient, CONSTRAINED_ONCHAIN)
                      │
                      ├─ Serialize event (10 fields)
                      ├─ Prepend randomness → 11 fields
                      ├─ encode_message(type_id, event_selector, content)
                      │     → prepend metadata → 12 fields
                      ├─ AES128::encrypt(plaintext, recipient)
                      └─ emit_private_log(tag || ciphertext)
                                                        │
                                                ┌───────┘
                                                │
                                          4. Discover logs by tag
                                             Decrypt with ivsk
                                             Strip metadata + randomness
                                             → 10 event fields
                                                        │
                                                        └──► 5. decodeReceiptFromFields(packedEvent)
                                                                 → { receiptId, noteHashInner, amount,
                                                                     recipientUserId, senderTpkMHash,
                                                                     senderPubKey, ecdsaSig }

                                                              6. Verify ECDSA P256 signature
                                                              7. Verify senderKeyHash consistency
                                                              8. Store receipt → annotate note
                                                                 → mark authoritative
```

## 2. Private event encryption and discovery

### How `self.emit(event).deliver_to(recipient, CONSTRAINED_ONCHAIN)` works

The `#[event]` macro in `aztec::macros::events::event` auto-generates `Serialize` and `EventInterface` trait implementations for the annotated struct. When `self.emit(event).deliver_to(to, MessageDelivery.CONSTRAINED_ONCHAIN)` is called, the following happens inside aztec-nr:

1. **Serialize** the event struct into an `Fr[]` array (fields in declaration order).
2. **Inject randomness**: A fresh random `Field` is prepended to the serialized event content. This randomness prevents event commitment preimage attacks and ensures unique event commitments (since commitments are nullifiers, duplicates are not allowed).
3. **Encode the message**: `encode_message(PRIVATE_EVENT_MSG_TYPE_ID, event_selector, msg_content)` prepends an expanded metadata field (containing the message type ID and event selector packed into a single `Field`).
4. **Encrypt**: AES128 encryption to the recipient's incoming viewing public key (`Ivpk`) via an ECDH shared secret:
   - Generate ephemeral secret key `esk`
   - Compute shared secret `S = esk * recipient_address`
   - Derive AES key from `S`
   - Encrypt the plaintext
   - Random padding is added to produce a fixed-length ciphertext (`MESSAGE_CIPHERTEXT_LEN`), hiding the actual event size.
5. **Tag for discovery**: A shared-secret-derived tag is prepended to the ciphertext so the recipient can efficiently query for relevant logs without trial-decrypting everything. The tag is derived from a handshake between sender and recipient.
6. **Emit**: The tagged ciphertext is emitted via `context.emit_private_log(tag || ciphertext)`.
7. **Constrain**: In `CONSTRAINED_ONCHAIN` mode, the circuit gates guarantee correct encryption and tag selection. The event commitment (a poseidon2 hash of `[randomness, ...serialized_event]`) is emitted as a nullifier, which is later used by the PXE to verify event authenticity.

### How `pxe.getPrivateEvents(eventSelector, filter)` discovers and decrypts

On the recipient's PXE:

1. The PXE syncs private state by scanning logs for matching tags (using the handshake protocol with the sender).
2. For each discovered log, the ciphertext is decrypted using the recipient's incoming viewing secret key (`ivsk`).
3. The decrypted message is decoded: metadata is stripped, the message type is verified as `PRIVATE_EVENT_MSG_TYPE_ID`, and the event selector (from metadata) is matched against the query filter.
4. The randomness field is stripped from the content, leaving just the serialized event fields.
5. The event commitment is validated against the nullifier tree.
6. The resulting `packedEvent: Fr[]` (the raw event fields in struct declaration order) is returned as a `PackedPrivateEvent`.

### Size constraints

- `MESSAGE_PLAINTEXT_LEN` = 14 fields (479 bytes / 32 bytes per field)
- `MESSAGE_EXPANDED_METADATA_LEN` = 1 field
- `MAX_MESSAGE_CONTENT_LEN` = 13 fields
- `PRIVATE_EVENT_RESERVED_FIELDS` = 1 (randomness)
- `MAX_EVENT_SERIALIZED_LEN` = 12 fields

Our `ReceiptEvent` has 10 fields, well within the 12-field maximum.

## 3. ReceiptEvent struct layout

The Noir struct is defined in `contracts/obsidion_token/src/main.nr`:

```noir
#[event]
struct ReceiptEvent {
    receipt_id: Field,         // [0]
    note_hash_inner: Field,    // [1]
    amount: Field,             // [2]
    recipient_user_id: Field,  // [3]
    sender_tpk_m_hash: Field,  // [4]  poseidon2(tpkM.x, tpkM.y)
    crypto_a: Field,           // [5]  ┐
    crypto_b: Field,           // [6]  │ 129-byte crypto blob
    crypto_c: Field,           // [7]  │ packed at 31 bytes/field
    crypto_d: Field,           // [8]  │
    crypto_e: Field,           // [9]  ┘
}
```

Fields `[5..9]` carry the P256 public key (64 bytes) and ECDSA signature (65 bytes) byte-packed across 5 `Field` elements at 31 bytes each.

## 4. Receipt signing (ECDSA P256 mock)

### Signature scheme

In the current implementation, receipts are signed with a **mock ECDSA P256 (secp256r1)** signer using Aztec's Barretenberg-backed `Ecdsa` class. In production, this will be replaced by real Apple App Attest keys.

```
createMockP256Signer()
  → privateKey: Buffer[32]  (random Fr.toBuffer())
  → publicKey:  Buffer[64]  (ecdsa.computePublicKey via Barretenberg)
```

### Payload layout

The signed payload is a deterministic byte buffer (`RECEIPT_PAYLOAD_V0`):

```
Offset  Length  Field
──────  ──────  ─────────────────────────
0       19      "OBSIDION_RECEIPT_V0" (ASCII domain separator)
19      32      receipt_id.toBuffer()
51      32      note_hash_inner.toBuffer()
83      16      amount (u128, big-endian)
99      32      recipient_user_id.toBuffer()
131     32      sender_tpk_m_hash.toBuffer()
163     32      sender_key_hash.toBuffer()
                ─────
Total:  195 bytes
```

### Sign and verify flow

1. **Sign**: `sha256(payload)` → `ecdsa.constructSignature(hash, privateKey)` → `EcdsaSignature { r[32], s[32], v[1] }`
2. **Verify**: `sha256(payload)` → `ecdsa.verifySignature(hash, pubKey, sig)` → `boolean`

The `sha256` is used as the message digest for ECDSA (standard for P256). This is distinct from the poseidon2 hash used for `tpkMHash`.

### Sender key hash

`computeSenderKeyHash(pubKey: Buffer) → poseidon2Hash(packBytesToFields(pubKey))` binds the receipt to a specific P256 public key. The 64-byte public key is packed into 3 fields using the byte-safe 31-bytes-per-field strategy, then hashed with poseidon2. This hash is included in the signed payload and verified for consistency during receipt verification (`verifySenderKeyHashConsistency`).

### Sender tpkM hash

`computeTpkMHash(tpkM.x, tpkM.y) → poseidon2Hash([x, y])` hashes the sender's Aztec master tagging public key coordinates. This uses **poseidon2** (not sha256) because the value passes through Noir `Field` elements in the capsule and event pipeline. SHA256 outputs can exceed the BN254 field modulus (~2^254), causing silent modular reduction when stored as a `Field`. Poseidon2 operates natively on field elements and always produces a valid `Fr`.

## 5. Byte-safe field packing

### The problem

A BN254 `Field` (Fr) has a modulus of approximately `2^254`. When converting a 32-byte buffer to `Fr` via `Fr.fromBuffer()`, values exceeding this modulus are silently reduced. This means:

- A 32-byte SHA256 hash, P256 public key coordinate, or ECDSA signature component may be corrupted when round-tripped through `Fr`.
- We discovered this when Schnorr signatures (64 bytes, two 32-byte halves) lost data after `Field` conversion. This directly motivated the switch to the byte-safe packing strategy.

### The solution: 31 bytes per field

By taking only 31 bytes per chunk (right-aligned in a 32-byte buffer), the maximum numeric value is `2^(31*8) = 2^248`, which is always below the BN254 field modulus. This guarantees lossless round-trips.

```typescript
// Pack: split into 31-byte chunks, right-align in 32-byte buffers
function packBytesToFields(bytes: Buffer): Fr[] {
  const fields: Fr[] = []
  for (let i = 0; i < bytes.length; i += 31) {
    const chunk = bytes.subarray(i, Math.min(i + 31, bytes.length))
    const padded = Buffer.alloc(32)
    chunk.copy(padded, 32 - chunk.length)  // right-align
    fields.push(Fr.fromBuffer(padded))
  }
  return fields
}

// Unpack: extract 31 bytes from each field's right side
function unpackFieldsToBytes(fields: Fr[], totalBytes: number): Buffer {
  const result = Buffer.alloc(totalBytes)
  let offset = 0
  for (const field of fields) {
    const buf = field.toBuffer()
    const chunkLen = Math.min(31, totalBytes - offset)
    buf.copy(result, offset, 32 - chunkLen, 32)
    offset += chunkLen
  }
  return result
}
```

### Crypto blob layout

The P256 public key and ECDSA signature are concatenated into a 129-byte blob, then packed into 5 fields:

```
Byte range   Content           Size
─────────    ───────           ────
0..63        pubkey (x || y)   64 bytes
64..95       sig.r             32 bytes
96..127      sig.s             32 bytes
128          sig.v             1 byte
                               ────
Total:                         129 bytes → ceil(129/31) = 5 fields
```

## 6. Capsule transport

### What capsules are

Capsules are Aztec's mechanism for injecting unconstrained (oracle) data into a private function call. The data is keyed by `(contract_address, slot_key)` and loaded via `capsules::load()`. Capsules are transient -- they exist only for the duration of the transaction simulation.

### Our usage

The sender's TypeScript code:
1. Encodes the signed receipt into a `Fr[10]` array via `encodeReceiptForCapsule()`.
2. Creates a `new Capsule(token.address, receiptId, capsuleData)`.
3. Passes the capsule with the transaction's `send()` options.

In the Noir contract:
```noir
let receipt_data: [Field; 10] = unsafe {
    let opt: Option<[Field; 10]> = capsules::load(self.address, receipt_id);
    assert(opt.is_some(), "missing receipt capsule");
    opt.unwrap()
};
```

The capsule data is **unconstrained** -- correctness is enforced by the app's policy: "only honor a note as authoritative if both the note AND a matching signed receipt exist." After loading, `capsules::delete()` performs best-effort cleanup.

## 7. Caller-provided note randomness

### Why it's needed

The sender needs to precompute `note_hash_inner` **before** transaction execution so it can be included in the signed receipt. Normally, aztec-nr generates random note randomness internally during `PrivateSet::insert()`, making the hash unpredictable beforehand.

### How it works

1. **Sender TS** generates `noteRandomness = Fr.random()` and computes:
   ```typescript
   noteHashInner = computeObsidionNoteHashInner({
     amount, receiptId, owner: recipientAddress,
     storageSlot: PRIVATE_BALANCES_SLOT, randomness: noteRandomness
   })
   ```

2. **Contract** calls `_increase_private_balance_with_randomness(to, amount, receipt_id, randomness)` which delegates to `balance_set_receipt.add_with_randomness()`.

3. **`add_with_randomness`** calls `create_and_deliver_note_with_randomness()` (in `note_with_randomness.nr`), which:
   - Computes `note_hash = note.compute_note_hash(owner, storage_slot, randomness)` using the caller-provided randomness
   - Calls `notify_created_note(...)` to register the note with the PXE oracle
   - Pushes the note hash onto the context
   - Encrypts the note plaintext via AES128 to the owner's viewing key
   - Prepends a discovery tag and emits the encrypted note log

This is inlined from aztec-nr because the `NewNote` struct is `pub(crate)` and cannot be constructed externally.

## 8. Inlined aztec-nr logic

Two files contain logic inlined from aztec-nr due to `pub(crate)` visibility restrictions:

### `note_with_randomness.nr`

Contains `create_and_deliver_note_with_randomness()`, a self-contained replacement for `PrivateSet::insert()` + `NoteMessage::deliver(CONSTRAINED_ONCHAIN)` that accepts caller-provided randomness. It reimplements:

- `prefix_with_tag()` (originally `pub(crate)` in aztec-nr's log emission)
- The full note creation, hash computation, oracle notification, and encrypted log emission pipeline

### `balance_set_receipt.nr`

Extends the standard `BalanceSet` pattern with `add_with_randomness()`, which delegates to `create_and_deliver_note_with_randomness` instead of the standard `PrivateSet::insert` flow.

### Upstream functions referenced

- `PrivateSet::insert()` → replaced by inline note creation
- `NoteMessage::deliver()` → replaced by inline encrypted log emission
- `prefix_with_tag()` → copied and modified (was `pub(crate)`)
- `private_note_to_message_plaintext()` → used directly (is `pub`)
- `AES128::encrypt()` → used directly
- `notify_created_note()` → used directly

## 9. PxeDataSource abstraction

The `PxeDataSource` class (in `dataSource.ts`) wraps the PXE to provide both note and receipt event access:

- **`NoteLogSource` interface**: `getNotes(filter)` -- queries the PXE for `ACTIVE_OR_NULLIFIED` notes to detect spend state.
- **`PxeDataSource` class**: Implements `NoteLogSource` and adds `getReceiptEvent(opts)` -- accepts a `receiptId` filter, returns a single `DecodedReceiptEvent | undefined`. Hardcoded to the `ObsidionToken.ReceiptEvent` selector, wraps `pxe.getPrivateEvents()` + `decodeReceiptFromFields()`.
- **`FakeDataSource`**: In-memory mock for unit tests.

`PxeDataSource` is injected into `LocalLedgerDb` as a `NoteLogSource` dependency. The `getReceiptEvent()` method is used independently in the integration test flow to look up a specific receipt by ID.

## 10. Diffs from original design

| Aspect | Original plan | Actual implementation |
|---|---|---|
| Receipt emission | Raw `context.emit_private_log()` with plaintext | Encrypted `self.emit(event).deliver_to()` via `#[event]` macro |
| Signature scheme | Schnorr over Grumpkin (tpkM keypair) | ECDSA P256 (secp256r1) mock signer |
| Signature failure | Schnorr sig_lo exceeded BN254 modulus → silent data loss | Byte-safe 31-byte/field packing avoids this entirely |
| tpkM hash | Not originally in receipt | Added as `sender_tpk_m_hash` field for future `user_id` derivation |
| tpkM hash function | sha256 (initial attempt) | poseidon2 (sha256 output exceeded field modulus through Noir Field) |
| Note randomness | aztec-nr managed internally | Caller-provided via inlined `create_and_deliver_note_with_randomness` |
| aztec-nr code | Used upstream directly | Inlined `note_with_randomness.nr` + `balance_set_receipt.nr` due to `pub(crate)` |
| Data source | `PxeNoteSource` (notes only) | `PxeDataSource` (notes + receipt events) |
| Capsule size | 9 fields | 10 fields (added `sender_tpk_m_hash`) |

## 11. user_id derivation (future)

The receipt carries both `sender_tpk_m_hash` (poseidon2 hash of the sender's Aztec master tagging public key) and the P256 public key (from which `sender_key_hash` can be derived). Together, these derive a `user_id` that binds the Aztec on-chain identity to the app-attest P256 key:

```typescript
export function computeUserId(tpkMHash: Fr, keyHash: Fr): Promise<Fr> {
  return poseidon2Hash([tpkMHash, keyHash])
}
```

The recipient verifies that `decoded.recipientUserId` matches their own independently derived `userId = computeUserId(myTpkMHash, myKeyHash)`. This ensures the receipt was intended for them and prevents replay to a different recipient.

The actual derivation scheme will be defined once the app-attest key management is finalized.

## 12. Key file locations

| File | Purpose |
|---|---|
| `contracts/obsidion_token/src/main.nr` | Contract: ReceiptEvent struct, transfer function, capsule loading, event emission |
| `contracts/obsidion_token/src/note_with_randomness.nr` | Inlined note creation with caller-provided randomness |
| `contracts/obsidion_token/src/balance_set_receipt.nr` | Balance set with `add_with_randomness` |
| `src/appAttest/localLedger/receiptCrypto.ts` | P256 signer, payload construction, signing, verification, byte-safe packing, capsule encode/decode |
| `src/appAttest/localLedger/dataSource.ts` | PxeDataSource (notes + receipt events), NoteLogSource interface |
| `src/appAttest/localLedger/LocalLedgerDb.ts` | Local ledger: receipt storage, note annotation, balance computation |
| `src/appAttest/localLedger/types.ts` | ReceiptRecord, NoteAnnotation, NoteFacts types + Zod schemas |
| `src/appAttest/localLedger/noteHash.ts` | `computeObsidionNoteHashInner` for client-side precomputation |
| `test/localLedger/localLedgerIntegration.test.ts` | Full E2E integration test (two-PXE sandbox) |
| `src/appAttest/localLedger/LocalLedgerDb.test.ts` | Unit tests with FakeDataSource |
