# Local Ledger DB v3 — Implementation Reference

Last updated: 2026-02-24

> **Status**: This document describes the **as-built** state of the Local Ledger DB and receipt
> system. It supersedes the v2 design draft (`LOCAL_LEDGER_V2.md`) and the implementation plan
> (`IMPLEMENTATION_PLAN.md`), which remain in the repo for historical context. All deviations from
> earlier documents are made explicit here.

---

## Table of contents

- [0. Abstract](#0-abstract)
- [1. Problem statement](#1-problem-statement)
- [2. Architecture overview](#2-architecture-overview)
- [3. Identity model (as implemented)](#3-identity-model-as-implemented)
- [4. ObsidionToken contract](#4-obsidiontoken-contract)
- [5. L2 private transfer — end-to-end flow](#5-l2-private-transfer--end-to-end-flow)
  - [5.1 Sender-side: precompute, sign, submit](#51-sender-side-precompute-sign-submit)
  - [5.2 Contract execution](#52-contract-execution)
  - [5.3 Recipient-side: discover, verify, annotate](#53-recipient-side-discover-verify-annotate)
  - [5.4 Sequence diagram](#54-sequence-diagram)
- [6. Receipt system](#6-receipt-system)
  - [6.1 ReceiptEvent struct (Noir)](#61-receiptevent-struct-noir)
  - [6.1a SenderChangeEvent struct (Noir)](#61a-senderchangeevent-struct-noir)
  - [6.2 Receipt payload and ECDSA P256 signing](#62-receipt-payload-and-ecdsa-p256-signing)
  - [6.3 Byte-safe field packing (31 bytes per field)](#63-byte-safe-field-packing-31-bytes-per-field)
  - [6.4 Capsule transport](#64-capsule-transport)
  - [6.5 Private event encryption and discovery](#65-private-event-encryption-and-discovery)
  - [6.6 Complete receipt anatomy](#66-complete-receipt-anatomy)
- [7. Caller-provided note randomness](#7-caller-provided-note-randomness)
- [8. LocalLedgerDb](#8-localledgerdb)
  - [8.1 Stored types](#81-stored-types)
  - [8.2 Annotation key: `noteHashInner` (reorg-stable)](#82-annotation-key-notehashinner-reorg-stable)
  - [8.3 `markNoteAuthoritativeByReceipt` validation steps](#83-marknoteauthoritativebyreceipt-validation-steps)
  - [8.4 Deposit and change note annotation](#84-deposit-and-change-note-annotation)
  - [8.4a `markChangeNoteAuthoritativeBySenderChangeEvent`](#84a-markchangenoteauthoritativebysenderchangeevent)
  - [8.4b `rehydrateSenderChangeNotes`](#84b-rehydratesenderchangenotes)
  - [8.4c `auditTxConservation`](#84c-audittxconservation)
  - [8.4d L1-anchored deposit provenance](#84d-l1-anchored-deposit-provenance)
  - [8.5 Balance computation](#85-balance-computation)
- [9. Reorg handling](#9-reorg-handling)
  - [9.1 PXE reorg behavior](#91-pxe-reorg-behavior)
  - [9.2 `rollbackToBlock(N)`](#92-rollbacktoblockn)
  - [9.3 Why `noteHashInner` keying is self-healing](#93-why-notehashinner-keying-is-self-healing)
  - [9.4 Consecutive reorgs](#94-consecutive-reorgs)
- [10. PxeDataSource abstraction](#10-pxedatasource-abstraction)
- [11. Benchmark results](#11-benchmark-results)
- [12. Mock status and production gaps](#12-mock-status-and-production-gaps)
- [13. Known issues and open questions](#13-known-issues-and-open-questions)
- [14. Security considerations](#14-security-considerations)
- [15. File map](#15-file-map)
- [16. Test coverage](#16-test-coverage)
- [17. Deviations from v2 and implementation plan](#17-deviations-from-v2-and-implementation-plan)

---

## 0. Abstract

The Local Ledger DB is an on-device, per-token annotation layer that sits on top of the Aztec PXE's
note store. It does **not** mirror PXE state; instead, it stores Obsidion-specific provenance
decisions ("is this note authoritative?") and verifies incoming transfer receipts bearing ECDSA P256
signatures. By separating **provenance** (who authorized) from **soundness** (correct execution),
the local ledger can reject notes that appear on-chain but lack a valid receipt from a registered
Obsidion client — providing protection against catastrophic L2 soundness bugs.

The current implementation is a **functional prototype** with mock components: the P256 signer is a
Barretenberg-backed mock (not Apple App Attest), enrollment checks are absent, L1 interactions are
stubbed, and there is no backend integration. Despite these mocks, the core data flow — from
client-side note hash precomputation through capsule transport, on-chain encrypted event emission,
recipient-side decryption, signature verification, and reorg-safe annotation — is fully implemented
and tested end-to-end against the Aztec sandbox.

---

## 1. Problem statement

### 1.1 The L2 soundness assumption

Aztec's privacy model relies on ZK proofs to guarantee value conservation: input notes are
nullified, output notes sum correctly, and no tokens are created or destroyed outside of
minting/burning. If an L2 soundness bug were discovered, an attacker could:

- **Fabricate notes** from thin air (free-mint)
- **Skip nullification** of spent notes (double-spend)
- **Inflate change notes** (retain full balance while appearing to send)

All three attacks produce structurally valid notes that the PXE happily accepts.

### 1.2 What the local ledger provides

The local ledger introduces a **second, orthogonal check**: every incoming transfer note must be
accompanied by a receipt — a signed attestation from a registered Obsidion client — before the
recipient's app treats it as spendable value. Without a valid receipt, the note is visible but not
authoritative.

| Guarantee                             | ZK proof | Receipt |
| ------------------------------------- | -------- | ------- |
| Value conservation (inputs = outputs) | Yes      | No      |
| Note nullification (no double-spend)  | Yes      | No      |
| WHO authorized the transfer           | No       | Yes     |
| WHAT amount they intended to send     | No       | Yes     |

The receipt and the ZK proof cover **non-overlapping** guarantees. Together they provide
defense-in-depth: an attacker must compromise **both** the ZK system and the receipt system to
produce fraudulent authoritative notes.

### 1.3 Two-balance model

From a single set of PXE notes, the local ledger derives two balances:

- **UX spendable** (`uxSpendable`): sum of all active notes (PXE view). This is what the user "sees"
  as their balance and can spend on L2.
- **Authoritative spendable** (`authoritativeSpendable`): sum of active notes that have been
  annotated as authoritative. This is the balance eligible for withdrawal/migration.

Notes without annotations are implicitly `unknown` — they count toward `uxSpendable` but not
`authoritativeSpendable`.

---

## 2. Architecture overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Recipient Device                           │
│                                                                    │
│  ┌──────────┐    ┌──────────────┐    ┌──────────────────────────┐ │
│  │   PXE    │───>│ PxeDataSource│───>│      LocalLedgerDb       │ │
│  │          │    │ (NoteLogSrc) │    │                          │ │
│  │ - notes  │    │ - getNotes() │    │ KV: annotations  (map)  │ │
│  │ - events │    │ - getNoteBy  │    │ KV: receipts     (map)  │ │
│  │          │    │   Hash()     │    │ KV: transactions (map)  │ │
│  │          │    │ - getReceipt │    │                          │ │
│  └──────────┘    │   Event()    │    │ - markNoteAuth*()       │ │
│                  └──────────────┘    │ - recordOutgoingTransfer │ │
│                                      │ - reconcilePending*()   │ │
│                                      │ - computeBalances()     │ │
│                                      │ - rollbackToBlock()     │ │
│                                      └──────────────────────────┘ │
│                                                                    │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │                    AztecAsyncKVStore                         │  │
│  │               (IndexedDB / LMDB backend)                    │  │
│  └──────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

Key design decisions:

- **No PXE mirroring** — PXE is the source of truth for note facts (active/nullified, amount, note
  hash, block number). The local ledger stores only annotations and receipts.
- **Scoped stores** — KV map keys are prefixed by `(scope, token)` to support multiple
  accounts/tokens without collision.
- **Lazy annotation** — un-annotated notes are implicitly `unknown`. Annotations are created only
  when provenance is established.

---

## 3. Identity model (as implemented)

### 3.1 Key hashing functions

All identity-related hashes use **poseidon2** to produce field-safe output. SHA256 was abandoned
because its 256-bit output can exceed the BN254 scalar field modulus (~2^254), causing silent data
loss when stored as `Fr`.

```typescript
computeSenderKeyHash(p256PubKey: Buffer): Promise<Fr>
  = poseidon2Hash(packBytesToFields(p256PubKey))

computeTpkMHash(tpkM.x: Fr, tpkM.y: Fr): Promise<Fr>
  = poseidon2Hash([tpkM.x, tpkM.y])

computeUserId(tpkMHash: Fr, senderKeyHash: Fr): Promise<Fr>
  = poseidon2Hash([tpkMHash, senderKeyHash])
```

### 3.2 Deviation from v2 spec

The v2 document specified:

- `p256_pubkey_hash_field = sha256(p256_pubkey_bytes)` mapped to a field
- `user_id = Poseidon2Sep(p256_pubkey_hash_field, tpk_m_hash, SEP_USER_ID)` with a domain separator

The implementation uses:

- `senderKeyHash = poseidon2Hash(packBytesToFields(p256PubKey))` (poseidon2 over byte-safe packed
  fields, not sha256)
- `userId = poseidon2Hash([tpkMHash, senderKeyHash])` (no domain separator yet)

The domain separator (`SEP_USER_ID`) is deferred until the enrollment registry is implemented.

---

## 4. ObsidionToken contract

The `ObsidionToken` contract (`contracts/obsidion_token/src/main.nr`) is a custom Noir token
contract with the following structure:

- **Note type**: Standard `UintNote { value: u128 }` from aztec-nr's `uint-note` crate. No custom
  join key — the `noteHashInner` in the receipt event is the canonical binding between note and
  receipt.
- **Storage**: `private_balances: Owned<BalanceSetReceipt>`, `name`, `symbol`, `decimals`, `minter`.
- **Key function**: `transfer_private_to_private(from, to, amount, note_randomness, _nonce)` —
  performs a private transfer with caller-provided randomness, capsule-loaded receipt, and
  conditional capsule-loaded sender-change event. `note_randomness` serves as the receipt capsule
  slot key; `note_randomness + 1` is the sender-change capsule slot key.
- **Receipt emission**:
  `self.emit(receipt_event).deliver_to(to, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
- **Sender-change emission** (conditional):
  `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)` — only when
  change > 0 (capsule present).
- **Inlined aztec-nr code**: `note_with_randomness.nr` and `balance_set_receipt.nr` are inlined from
  aztec-nr due to `pub(crate)` visibility restrictions on `NewNote` and `prefix_with_tag`.

The contract does **not** have public state for total supply (removed to simplify).

---

## 5. L2 private transfer — end-to-end flow

### 5.1 Sender-side: precompute, sign, submit

1. **Generate randomness**: `noteRandomness = Fr.random()`
2. **Precompute note hash**:
   `noteHashInner = computeUintNoteHashInner({ amount, owner, storageSlot, randomness })` using
   two-round poseidon2 with `GENERATOR_INDEX__NOTE_HASH`.
3. **Build and sign receipt** (signature 1): construct the canonical 171-byte receipt payload
   binding all receipt fields, `sha256(payload)`, sign with ECDSA P256.
4. **Build and sign sender-change event** (signature 2, skip if zero-change): construct the
   canonical 170-byte sender-change payload, `sha256(payload)`, sign with ECDSA P256.
5. **Encode merged transfer capsule**: pack all receipt + sender-change data into a single 16-field
   `Fr[]` via `encodeTransferCapsule`. Capsule slot key: `k = noteRandomness`. For zero-change
   transfers, the sender crypto fields `[11-15]` are all zeros (no sender signature needed).
6. **Submit transaction**: call `transfer_private_to_private(from, to, amount, noteRandomness, 0)`
   with `capsules: [transferCapsule]`.

### 5.2 Contract execution

1. Validate caller authwit and `from != to`.
2. `_decrease_private_balance_with_change_randomness(from, amount, max_notes, note_randomness)` —
   nullify sender's input notes, create change note using the **same** `note_randomness` as the
   recipient note (shared randomness — see §7.1). When change is zero, `add_with_randomness` is a
   no-op (no note created). `burn_private` continues to call the original
   `_decrease_private_balance` which uses internal randomness, keeping its ABI unchanged.
3. `_increase_private_balance_with_randomness(to, amount, randomness)` — create recipient note using
   caller-provided randomness via inlined `create_and_deliver_note_with_randomness`.
4. Load merged transfer capsule: `capsules::load(self.address, note_randomness)` → `[Field; 16]`.
5. Build `ReceiptEvent` from fields `[0,1,2,4,5,6-10]`.
6. Emit: `self.emit(receipt_event).deliver_to(to, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
7. Build `SenderChangeEvent` from fields `[0,1,3,4,5,11-15]`.
8. Emit: `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
9. Cleanup: `capsules::delete(self.address, note_randomness)`.

   Both events are emitted unconditionally. For zero-change transfers, the sender crypto blob
   `[11-15]` is all zeros; `PxeDataSource.getSenderChangeEvents()` filters these sentinel events by
   checking for an all-zero `senderPubKey`.

### 5.3 Recipient-side: discover, verify, annotate

1. **Discover note**: PXE syncs the encrypted note log, decrypts it, and adds the note to the note
   store.
2. **Discover receipt event**: PXE syncs the encrypted private event log, decrypts it, validates the
   event commitment against the nullifier tree.
3. **Decode receipt**: `decodeReceiptFromFields(packedEvent)` → `DecodedReceiptEvent`.
4. **Verify signature**: reconstruct the canonical payload from decoded fields, verify ECDSA P256.
5. **Verify key consistency**:
   `verifySenderKeyHashConsistency(senderPubKey, receipt.senderKeyHash)`.
6. **Store and annotate**: `upsertReceipt(receipt)` +
   `markNoteAuthoritativeByReceipt({ noteIndex })`. The receipt is keyed by `noteHashInner`, so
   lookup is automatic.
7. **Compute balances**: `computeBalances()` now includes the note in `authoritativeSpendable`.

### 5.4 Sequence diagram

```mermaid
sequenceDiagram
  participant STS as Sender TS
  participant Contract as ObsidionToken
  participant RPXE as Recipient PXE
  participant RTS as Recipient TS
  participant LDB as LocalLedgerDb

  Note over STS: 1. Generate noteRandomness
  Note over STS: 2. Precompute noteHashInner (two-round poseidon2)
  Note over STS: 3. Build payload, sign ECDSA P256
  Note over STS: 4. Encode receipt into 10-field capsule

  STS->>Contract: transfer_private_to_private(from, to, amount, noteRandomness, nonce) + capsule(slot=noteRandomness)

  Note over Contract: Nullify sender notes, create change note
  Note over Contract: Create recipient note with caller-provided randomness
  Note over Contract: Load capsule by noteRandomness, build ReceiptEvent
  Contract->>RPXE: emit encrypted note log (AES128 to recipient Ivpk)
  Contract->>RPXE: emit encrypted receipt event (AES128 to recipient Ivpk)

  Note over RPXE: Discover logs by tag
  Note over RPXE: Decrypt note + receipt event with ivsk
  Note over RPXE: Validate event commitment against nullifier tree

  RTS->>RPXE: getPrivateEvents(ReceiptEvent selector)
  RPXE-->>RTS: DecodedReceiptEvent (10 fields)

  Note over RTS: decodeReceiptFromFields -> noteHashInner, amount, l1BlockNumber, senderPubKey, ecdsaSig

  RTS->>RTS: Verify ECDSA P256 signature over canonical payload
  RTS->>RTS: Verify senderKeyHash consistency (poseidon2)

  RTS->>LDB: upsertReceipt(receipt) [keyed by noteHashInner]
  RTS->>LDB: markNoteAuthoritativeByReceipt(noteIndex)

  Note over LDB: Validate note exists in PXE
  Note over LDB: Look up receipt by note's noteHashInner
  Note over LDB: Check amount binding
  Note over LDB: Check recipientUserId (if configured)
  Note over LDB: Write annotation keyed by noteHashInner

  RTS->>LDB: computeBalances()
  LDB-->>RTS: uxSpendable, authoritativeSpendable
```

---

## 6. Receipt system

### 6.1 ReceiptEvent struct (Noir)

```noir
#[event]
struct ReceiptEvent {
    note_hash_inner: Field,    // [0]
    amount: Field,             // [1]
    recipient_user_id: Field,  // [2]
    sender_tpk_m_hash: Field,  // [3]  poseidon2(tpkM.x, tpkM.y)
    l1_block_number: Field,    // [4]  L1 block observed before signing
    crypto_a: Field,           // [5]  ┐
    crypto_b: Field,           // [6]  │ 129-byte crypto blob
    crypto_c: Field,           // [7]  │ packed at 31 bytes/field
    crypto_d: Field,           // [8]  │
    crypto_e: Field,           // [9]  ┘
}
```

`receipt_id` was removed — `noteHashInner` is the unique binding between note and receipt (see §6.6
for rationale). The capsule slot key is now `note_randomness` instead of `receipt_id`.

### 6.1a SenderChangeEvent struct (Noir)

```noir
#[event]
struct SenderChangeEvent {
    recipient_note_hash_inner: Field,  // [0]
    transfer_amount: Field,            // [1]  u128 cast to Field
    note_randomness: Field,            // [2]  shared with recipient note + change note
    sender_tpk_m_hash: Field,          // [3]
    l1_block_number: Field,            // [4]
    crypto_a: Field,                   // [5]  ┐
    crypto_b: Field,                   // [6]  │ 129-byte crypto blob
    crypto_c: Field,                   // [7]  │ packed at 31 bytes/field
    crypto_d: Field,                   // [8]  │
    crypto_e: Field,                   // [9]  ┘
}
```

Delivery: `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.

**Why no `changeAmount` or `changeNoteHashInner`**: the sender cannot know the exact change amount
until simulation executes `try_sub` (note selection). Including change fields would require
post-simulation signing, which is undesirable (chicken-and-egg problem). Change notes are located
deterministically by `(txHash, noteRandomness)` from PXE note metadata. The per-tx conservation
audit (§8.4c) catches inflation that the signature cannot.

**Capsule slot key**: both events share a single merged capsule at `k = note_randomness`.

Field `[4]` is the L1 block number the sender observed right before signing the receipt. It is
included in the signed payload so tampering is detectable. The recipient uses it to verify that if
the sender was later revoked on L1, the revocation occurred after this block (TOCTOU mitigation).

Fields `[5..9]` carry the P256 public key (64 bytes) and ECDSA signature (65 bytes = r 32 + s 32 +
v 1) byte-packed across 5 `Field` elements at 31 bytes each.

### 6.2 Receipt payload and ECDSA P256 signing

The signed payload is a deterministic 171-byte buffer:

```
Offset  Length  Field
──────  ──────  ─────────────────────────
0       19      "OBSIDION_RECEIPT_V2" (ASCII domain separator)
19      32      note_hash_inner.toBuffer()
51      16      amount (u128, big-endian)
67      32      recipient_user_id.toBuffer()
99      32      sender_tpk_m_hash.toBuffer()
131     32      sender_key_hash.toBuffer()
163     8       l1_block_number (u64, big-endian)
                ─────
Total:  171 bytes
```

`receipt_id` was removed from the payload (saving 32 bytes) because `noteHashInner` already uniquely
binds a note to its receipt. The domain separator was bumped from V1 to V2.

Sign flow: `sha256(payload)` → `ecdsa.constructSignature(hash, privateKey)` →
`EcdsaSignature { r, s, v }`.

**l1_block_number**: The sender queries the latest L1 block number right before constructing the
payload. Because it is part of the signed data, it cannot be tampered with by an attacker. The
recipient can later check the sender's enrollment status at this block on L1, preventing a revoked
sender from replaying a receipt signed after revocation.

**Mock status**: The signer uses Barretenberg's `Ecdsa` class with `secp256r1` curve. In production
this will be replaced by Apple App Attest assertions using a real Secure Enclave-backed P256 key.

### 6.3 Byte-safe field packing (31 bytes per field)

BN254 `Fr` has a modulus of ~2^254. A 32-byte buffer can exceed this modulus, causing silent data
loss via `Fr.fromBuffer()`. The solution: pack byte arrays into 31-byte chunks (max value 2^248),
right-aligned in 32-byte buffers. This guarantees lossless round-trips for P256 keys and ECDSA
signatures.

Crypto blob layout (129 bytes → 5 fields):

```
0..63     pubkey (x, y)    64 bytes
64..95    sig.r            32 bytes
96..127   sig.s            32 bytes
128       sig.v            1 byte
```

### 6.4 Capsule transport

Capsules inject unconstrained oracle data into a private function call, keyed by
`(contract_address, slot_key)`. The sender encodes the signed receipt into `Fr[10]` via
`encodeReceiptForCapsule()`, creates a `new Capsule(token.address, noteRandomness, capsuleData)`,
and passes it with the transaction's `send()` options. The contract loads it with
`capsules::load(self.address, note_randomness)`.

`note_randomness` is used as the capsule slot key because it is unique per transaction (randomly
generated) and known to both the sender TS code and the Noir contract at load time.

Capsule data is **unconstrained** — correctness is enforced by the app's policy: "only honor a note
as authoritative if both the note AND a matching signed receipt exist."

### 6.5 Private event encryption and discovery

The `self.emit(event).deliver_to(recipient, UNCONSTRAINED_ONCHAIN)` pipeline:

1. Serialize the `ReceiptEvent` struct into 10 `Fr` fields.
2. Prepend a random `Field` (prevents event commitment preimage attacks).
3. Encode the message (prepend metadata field with type ID + event selector).
4. AES128-encrypt to recipient's incoming viewing public key (`Ivpk`) via ECDH shared secret.
5. Prepend a discovery tag derived from sender-recipient handshake.
6. Emit as `context.emit_private_log(tag, ciphertext)`.

In `UNCONSTRAINED_ONCHAIN` mode, the AES128 encryption is **not** constrained in the proving circuit
(removed via dead-code elimination), saving ~34k gates compared to `CONSTRAINED_ONCHAIN`. The event
commitment is still emitted as a nullifier for authenticity verification.

The recipient discovers the event via `pxe.getPrivateEvents(eventSelector, filter)`, which decrypts
the ciphertext with the recipient's `ivsk`, strips metadata and randomness, validates the event
commitment, and returns the raw event fields.

### 6.6 Complete receipt anatomy

A "receipt" in this system is not a single monolithic blob. It is composed of three layers that
serve different purposes:

#### Layer 1: Signed payload (171 bytes) — the data that is signed

```
"OBSIDION_RECEIPT_V2" || note_hash_inner || amount
|| recipient_user_id || sender_tpk_m_hash || sender_key_hash
|| l1_block_number
```

This is the canonical byte buffer constructed by `buildReceiptPayload()`. It is hashed with SHA-256
and then signed with ECDSA P256. The `sender_key_hash` is not transmitted in the on-chain event (it
can be recomputed from the public key by the verifier), but it is included in the signed data to
bind the key hash to the receipt.

#### Layer 2: On-chain event (10 Fields) — the data transmitted to the recipient

```
[0]  note_hash_inner      — precomputed inner note hash (primary key)
[1]  amount               — transfer amount (as Field)
[2]  recipient_user_id    — poseidon2(tpkM_hash, key_hash) of recipient
[3]  sender_tpk_m_hash    — poseidon2(tpkM.x, tpkM.y) of sender
[4]  l1_block_number      — L1 block at signing time (as Field)
[5]  crypto_a             ┐
[6]  crypto_b             │ 129-byte blob: pubkey_x(32) || pubkey_y(32)
[7]  crypto_c             │              || sig_r(32) || sig_s(32) || sig_v(1)
[8]  crypto_d             │ packed at 31 bytes per Field
[9]  crypto_e             ┘
```

This is the `ReceiptEvent` Noir struct, serialized to 10 `Fr` fields. It carries everything the
recipient needs to verify the receipt: the transfer metadata, the sender's P256 public key, and the
ECDSA signature — all encrypted to the recipient.

#### Layer 3: Stored record (`ReceiptRecord`) — the data persisted in the local ledger KV store

```typescript
{
  noteHashInner, amount, recipientUserId,
  senderTpkMHash, senderKeyHash, senderPubKeyHex, ecdsaSigHex,
  l1BlockNumber, verificationStatus, verificationError?
}
```

This is decoded from the on-chain event by `decodeReceiptFromFields()` and enriched with
`senderKeyHash` (recomputed from the public key). Stored keyed by `noteHashInner`.

#### Why `receipt_id` was removed

The `receipt_id` field was originally a join key linking a note to its receipt event. Since the
receipt event already contains `note_hash_inner` — a cryptographically unique identifier derived
from the note preimage — the join is redundant. Removing `receipt_id` yields:

- **Simpler note type**: standard `UintNote { value: u128 }` instead of custom
  `ObsidionTransferNote { value: u128, receipt_id: Field }`
- **Smaller payload**: 171 bytes instead of 203 bytes
- **Fewer fields**: 10 on-chain fields instead of 11
- **No replay guard needed**: receipts are keyed by `noteHashInner` (1:1 by construction)
- **`note_randomness` as capsule key**: replaces `receipt_id` for capsule slot addressing

#### What is NOT in the receipt

| Field                             | Why absent                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `receipt_id`                      | Removed — `noteHashInner` is the canonical binding; see rationale above                                                    |
| `sender_key_hash`                 | Not in the event; recomputed by recipient from `senderPubKey` via `poseidon2(packBytesToFields(pubKey))`                   |
| `authData` / App Attest assertion | Mocked in current design; the mock replaces App Attest with pure ECDSA P256. Production will include real assertion data   |
| `note_randomness`                 | Part of the note preimage, not the receipt. The sender uses it to precompute `note_hash_inner` and as the capsule slot key |

---

## 7. Caller-provided note randomness

### Why it's needed

The sender must precompute `noteHashInner` **before** transaction execution to include it in the
signed receipt. Normally, aztec-nr generates random note randomness internally during
`PrivateSet::insert()`, making the hash unpredictable.

### How it works

The sender generates `noteRandomness = Fr.random()` and computes a two-round poseidon2 hash matching
the standard `UintNote`'s `#[note]` macro formula:

```
partial_commitment = poseidon2_hash_with_separator(
  [owner, storage_slot, randomness],
  GENERATOR_INDEX__NOTE_HASH
)
noteHashInner = poseidon2_hash_with_separator(
  [partial_commitment, value],
  GENERATOR_INDEX__NOTE_HASH
)
```

This two-round hash supports the partial note system in aztec-nr (the first round hashes
owner-specific fields, the second round incorporates the note value). It is implemented in
`noteHash.ts` as `computeUintNoteHashInner()`. The contract accepts the randomness as a parameter
and delegates to inlined `create_and_deliver_note_with_randomness()`, which replaces the standard
`PrivateSet::insert()` flow.

### 7.1 Shared randomness for change notes

The same `noteRandomness` is reused for **both** the recipient note and the sender's change note.
This enables the sender to precompute `changeNoteHashInner` before execution:

```typescript
changeNoteHashInner = computeUintNoteHashInner({
  amount: inputTotal - transferAmount, // expectedChange
  owner: senderAddress,
  storageSlot: PRIVATE_BALANCES_SLOT,
  randomness: noteRandomness, // shared with recipient note
})
```

The contract uses `_decrease_private_balance_with_change_randomness` (an internal function) which
passes `note_randomness` through to `add_with_randomness` for the change note. `burn_private`
continues to use the original `_decrease_private_balance` with internally-generated randomness.

**Collision safety**: although both the recipient note and the change note use the same
`randomness`, their `noteHashInner` values differ because `owner` is a distinct input to
`poseidon2_hash_with_separator` — the recipient's `owner` is `to` while the change note's `owner` is
`from`, and `from != to` is asserted.

**Privacy trade-off**: a recipient who learns the sender's address and the shared `noteRandomness`
(both obtainable from the encrypted event and block data) could brute-force the sender's
`inputTotal` by iterating candidate amounts and checking if the resulting `changeNoteHashInner`
appears in the note hash tree. This is an acceptable information leak because:

1. In most transfers the input notes are already visible to the sender and are nullified publicly.
2. The recipient already knows the transfer amount (it is in the receipt).
3. The brute-force space is bounded by practical `UintNote` values.

This trade-off was considered acceptable for the simplicity it provides: no additional ABI
parameter, no separate randomness generation, and deterministic `changeNoteHashInner` precomputation
using a single `Fr`.

**Zero-change case**: when `expectedChange === 0`, no change note is created (the contract's
`add_with_randomness` is a no-op for zero). The merged capsule's sender crypto fields `[11-15]` are
all zeros. The contract still emits a `SenderChangeEvent` with the zero crypto blob (sentinel).
`PxeDataSource.getSenderChangeEvents()` filters these out by checking for an all-zero
`senderPubKey`, so no annotation is written for the non-existent change note.

### Inlined aztec-nr code

Two files are inlined from aztec-nr due to `pub(crate)` visibility on `NewNote` and
`prefix_with_tag`:

- `note_with_randomness.nr` — full note creation, hash, oracle notification, encrypted log emission
- `balance_set_receipt.nr` — extends `BalanceSet` with `add_with_randomness()`

---

## 8. LocalLedgerDb

### 8.1 Stored types

#### `NoteAnnotation` (keyed by `noteHashInner`)

```typescript
interface NoteAnnotation {
  noteHashInner: string // primary key (reorg-stable, Fr hex)
  authoritativeStatus: AuthoritativeStatus // "unknown" | "non_authoritative" | "authoritative"
  provenanceType: ProvenanceType // "deposit" | "receipt" | "change_derived"
  decidedAtCheckpoint: number // L2 block number — rollback boundary
  noteIndex?: string // debug metadata, may be stale after reorg
}
```

#### `ReceiptRecord` (keyed by `noteHashInner`)

```typescript
interface ReceiptRecord {
  noteHashInner: string // Fr hex — primary key, binds to a specific note
  amount: string // decimal string
  recipientUserId: string // Fr hex
  senderTpkMHash: string // Fr hex — poseidon2(tpkM.x, tpkM.y)
  senderKeyHash: string // Fr hex — poseidon2(packBytesToFields(p256PubKey))
  senderPubKeyHex: string // 64-byte P256 pubkey (x,y), hex
  ecdsaSigHex: string // 65-byte ECDSA sig (r,s,v), hex
  l1BlockNumber: string // decimal string — L1 block at signing time
  verificationStatus: VerificationStatus // "pending" | "valid" | "invalid"
  verificationError?: string
}
```

#### `DepositRecord` (keyed by `messageKey:messageLeafIndex`)

```typescript
interface DepositRecord {
  depositKey: string // composite key: "${messageKey}:${messageLeafIndex}"
  l1BlockNumber: string // decimal string — L1 block of deposit tx
  amount: string // decimal string — deposit amount
  messageKey: string // bytes32 hex — Inbox message key
  messageLeafIndex: string // decimal string — Inbox leaf index
  claimSecretHash: string // hex — secret hash for L2 message consumption
  l2ClaimTxHash?: string // hex — L2 claim tx hash (set after claiming)
  noteHashInner?: string // hex — linked note hash (set after matching)
}
```

> **Note**: `TransactionRecord` was removed in this version. Sender-side change note annotation is
> now derived entirely from on-chain `SenderChangeEvent`s (see §8.4a below).

All stored types have Zod schemas for runtime validation of values loaded from the KV store.

#### `NoteFacts` (runtime, not stored)

```typescript
interface NoteFacts {
  noteIndex: bigint // NoteDao.index — tree leaf position
  noteHashInner: string // NoteDao.noteHash — inner note hash (Fr hex)
  amount: bigint // decoded note value
  l2BlockNumber: number // L2 block of inclusion
  status: NoteLiveness // "active" | "nullified"
  txHash: string // NoteDao.txHash — transaction that created this note
  noteRandomness: string // NoteDao.randomness — randomness injected into note hash
  siloedNullifier: string // NoteDao.siloedNullifier — for conservation audit
}
```

### 8.2 Annotation key: `noteHashInner` (reorg-stable)

Annotations are keyed by `noteHashInner` — the inner note hash — instead of `noteIndex` (the
note-hash-tree leaf position). This is the critical design choice for reorg resilience:

| Property           | `noteIndex`                | `noteHashInner`                                    |
| ------------------ | -------------------------- | -------------------------------------------------- |
| Reorg-stable       | No — tree position changes | Yes — same preimage = same hash                    |
| Unique             | Yes (tree leaf)            | Practically yes (includes per-note random `Field`) |
| Available from PXE | `NoteDao.index`            | `NoteDao.noteHash`                                 |

`noteHashInner` is deterministic from the note preimage `(value, owner, storage_slot, randomness)`,
all of which are caller-provided. Same transaction bytes → same note → same `noteHashInner`,
regardless of which block the tx lands in.

### 8.3 `markNoteAuthoritativeByReceipt` validation steps

The full validation flow (in order):

1. **Note lookup**: find note by `noteIndex` in PXE via `NoteLogSource`. Throw if missing.
2. **Receipt lookup**: find receipt by `note.noteHashInner` in the `receipts` map. Throw if missing.
   (Receipts are keyed by `noteHashInner`, so the binding is structural.)
3. **Already-annotated guard**: check `annotations[noteHashInner]`.
   - If annotation exists with `provenanceType === "receipt"` → **idempotent return** (post-reorg
     no-op).
   - If annotation exists with a **different** provenance → throw "already annotated".
4. **Amount binding**: `receipt.amount === note.amount`.
5. **recipientUserId check** (optional): if `LocalLedgerDbOpts.recipientUserId` is set, verify
   `receipt.recipientUserId` matches.
6. **ECDSA P256 signature verification**: reconstruct canonical payload, verify against
   `receipt.senderPubKeyHex` and `receipt.ecdsaSigHex`.
7. **senderKeyHash consistency**: verify `poseidon2Hash(packBytesToFields(pubKey))` matches
   `receipt.senderKeyHash`.
8. **Write annotation**: atomically write `NoteAnnotation` keyed by `noteHashInner` inside
   `store.transactionAsync()`.

Steps 4 (receiptId cross-validation) and 8 (replay guard) from the previous design were removed
because `receipt_id` no longer exists. Receipts are keyed by `noteHashInner`, making the binding
structural and replay impossible by construction (one `noteHashInner` can have at most one receipt).

### 8.4 Deposit and change note annotation

- **Deposits**: `markNoteAuthoritativeDeposit({ noteIndex, depositKey? })` — marks by caller intent.
  Provenance type = `deposit`. When `depositKey` is provided, the linked `DepositRecord` is updated
  with the matched `noteHashInner` for traceability back to the L1 event. For full-reload recovery,
  see §8.4d below.

- **Change notes**: Change note annotation is derived from on-chain `SenderChangeEvent`s rather than
  local-only `TransactionRecord`s. See §8.4a below.

### 8.4a `markChangeNoteAuthoritativeBySenderChangeEvent`

```typescript
async markChangeNoteAuthoritativeBySenderChangeEvent(args: {
  decoded: DecodedSenderChangeEvent
  meta: { txHash: string }
}): Promise<NoteFacts | undefined>
```

Verifies and annotates a sender's change note using an on-chain `SenderChangeEvent`:

1. **Signature verification**: rebuild the 170-byte sender-change payload from decoded fields,
   `sha256(payload)`, verify ECDSA P256 with the embedded `senderPubKey`.
2. **Key consistency** (optional): if `senderKeyHash` is configured, verify
   `poseidon2(packBytesToFields(senderPubKey)) === expectedHash`.
3. **Locate change note**: find the unique active note with
   `note.txHash === meta.txHash && note.noteRandomness === decoded.noteRandomness.toString()`.
4. **Annotate**: write `NoteAnnotation` with `provenanceType = "change_derived"`.

Returns the matched note on success, `undefined` if no note found yet (pending).

### 8.4b `rehydrateSenderChangeNotes` (full-reload)

```typescript
async rehydrateSenderChangeNotes(args: {
  events: Array<{ decoded: DecodedSenderChangeEvent; meta: { txHash: string; l2BlockNumber: number } }>
}): Promise<RehydrateResult>
```

Processes a batch of on-chain `SenderChangeEvent`s to re-annotate change notes after a full reload
(PXE + KV wiped, re-synced from chain). For each event, calls
`markChangeNoteAuthoritativeBySenderChangeEvent`. Returns `{ annotated, pending, failed }`.

### 8.4c `auditTxConservation` (per-tx value conservation)

```typescript
async auditTxConservation(args: {
  txHash: string
  senderEvents: Array<{ decoded: DecodedSenderChangeEvent }>
  txNullifiers: string[]
}): Promise<void>
```

Verifies that for a given transaction: `sum(spent inputs) == sum(transfers) + sum(change notes)`.
Throws on violation. This catches "inflated change" bugs even if the sender signature is valid
(since the signature does not bind the change amount).

**Zero-change transfers**: no `SenderChangeEvent` is emitted when change == 0. Rehydrate logic must
handle "transfer with no sender event = zero change" by verifying input nullification only.

### 8.4d L1-anchored deposit provenance

Deposit notes originate from an L1 `DepositToAztecPrivate` event on the TokenPortal contract,
followed by an L2 claim transaction that calls `claim_private` on the TokenBridge, which internally
mints a private note to the recipient.

**Stored type: `DepositRecord`** (KV-serializable, keyed by
`depositKey = ${messageKey}:${messageLeafIndex}`):

| Field              | Type   | Description                             |
| ------------------ | ------ | --------------------------------------- |
| `depositKey`       | string | Composite primary key (globally unique) |
| `l1BlockNumber`    | string | L1 block number of deposit tx           |
| `amount`           | string | Deposit amount (decimal)                |
| `messageKey`       | string | Inbox message key (bytes32 hex)         |
| `messageLeafIndex` | string | Inbox leaf index (decimal)              |
| `claimSecretHash`  | string | Secret hash for L2 message consumption  |
| `l2ClaimTxHash?`   | string | L2 claim tx hash, set after claiming    |
| `noteHashInner?`   | string | Linked note hash, set after matching    |

**Runtime type: `L1DepositEvent`** (returned from `L1DataSource.getPrivateDepositEvents`):

| Field                               | Type   | Description               |
| ----------------------------------- | ------ | ------------------------- |
| `amount`                            | bigint | Deposit amount            |
| `secretHashForL2MessageConsumption` | string | Secret hash (hex)         |
| `messageKey`                        | string | Inbox key (hex)           |
| `messageLeafIndex`                  | bigint | Inbox leaf index          |
| `l1BlockNumber`                     | bigint | L1 block number           |
| `l1TxHash`                          | string | L1 transaction hash (hex) |

**Initial flow** (client knows the full deposit lifecycle):

1. Bridge tokens on L1 → receive `(messageKey, messageLeafIndex, claimSecret, claimSecretHash)`.
2. `upsertDeposit(record)` to persist the deposit metadata.
3. Make message consumable on L2 (2 blocks of rollup progress).
4. Call `claim_private` on L2 → note minted → `linkDepositToClaimTx(key, l2ClaimTxHash)`.
5. Find the newly-minted note by amount/txHash →
   `markNoteAuthoritativeDeposit({ noteIndex, depositKey })`.

**Full-reload recovery** (`rehydrateDepositNotes`):

When the KV store is wiped, annotations and deposit records are lost. Recovery uses a heuristic:

1. Scan L1 for `DepositToAztecPrivate` events via `L1DataSource.getPrivateDepositEvents()`.
2. Fetch all active, un-annotated L2 notes.
3. Group both sets by amount, sort chronologically (L1 by `l1BlockNumber`, L2 by `l2BlockNumber`).
4. Pair events to notes 1:1 within each amount group, earliest first.
5. For each pair: create a `DepositRecord`, annotate the note as `Deposit`.

**Limitations**: the heuristic can mismatch if multiple deposits of the same amount exist and one
failed to claim, or if notes from different provenance (e.g., a transfer for the exact same amount)
are present. In production, the Obsidion portal emits a richer `DepositToAztec` event with
`recipientHash` and a secret, enabling deterministic matching.

### 8.5 Balance computation

```typescript
async computeBalances(): Promise<BalanceResult> {
  const seenAuth = new Set<string>()
  for each note from PXE:
    if note.status !== Active → skip
    uxSpendable += note.amount
    if seenAuth.has(note.noteHashInner) → skip (dedup)
    if annotations[note.noteHashInner] is Authoritative:
      authoritativeSpendable += note.amount
      seenAuth.add(note.noteHashInner)
  return { uxSpendable, authoritativeSpendable }
}
```

Note liveness and amounts are **always read from PXE** at query time — never cached in the local
ledger.

**`noteHashInner` deduplication**: if multiple active notes share the same `noteHashInner` (which
should not happen under correct ZK execution but could occur under a soundness failure), only the
first is counted toward `authoritativeSpendable`. This prevents a duplicated note from inflating the
authoritative balance.

---

## 9. Reorg handling

### 9.1 PXE reorg behavior

When PXE receives a `chain-pruned` event at block `N`:

1. **Un-nullify**: notes nullified in blocks > N are moved back to active. Their `noteIndex` is
   unchanged.
2. **Delete**: active notes created in blocks > N are permanently removed. Their `noteIndex` slots
   are gone.
3. **Reset tags**: all note tagging indexes are cleared, forcing a full tag resync.

After rollback, PXE resumes syncing from block N+1 on the new chain.

### 9.2 `rollbackToBlock(N)`

```typescript
async rollbackToBlock(blockNumber: number): Promise<void> {
  // Inside transactionAsync:
  for each [key, annotation] in annotations:
    if annotation.decidedAtCheckpoint > blockNumber:
      delete annotations[key]

  // Receipts are NOT deleted — they are signed artifacts independent of chain state.
}
```

Must be called **synchronously** with PXE's `chain-pruned` handler, before re-sync begins:

```
chain-pruned(N)
  → PXE: rollbackNotesAndNullifiers(N, lastSynced)
  → PXE: resetNoteSyncData()
  → LocalLedgerDb: rollbackToBlock(N)                   ← annotations above N deleted
  → PXE resumes sync from N+1
  → ... after re-sync ...
  → LocalLedgerDb: rehydrateSenderChangeNotes(events)   ← re-annotates from on-chain events
```

### 9.3 Why `noteHashInner` keying is self-healing

If a transaction is re-included after a reorg, the resulting note has a **new** `noteIndex`
(different tree position) but the **same** `noteHashInner` (same preimage). With `noteHashInner`
keying:

- If `rollbackToBlock` was called: the annotation was deleted, re-annotation works (replay guard is
  clear, receipt still exists).
- If `rollbackToBlock` was NOT called (e.g., hook missed): the annotation at `noteHashInner` still
  exists. The idempotent guard detects receipt provenance and returns silently. `computeBalances()`
  reads the note at its new `noteIndex`, looks up `annotations[noteHashInner]`, and finds it. Zero
  manual intervention needed.

### 9.4 Consecutive reorgs

`rollbackToBlock(N)` is monotonically correct: calling it with decreasing block numbers (e.g., 7
then 4) produces the same result as calling it once with the lowest value (4). Each call deletes
annotations with `decidedAtCheckpoint > N`, which is a superset of the previous call's deletions.

This works correctly for:

- Notes deleted then re-included on a new chain
- Notes un-nullified (nullification was in a reorged block)
- Annotations written during re-sync then rolled back again
- Receipts (never deleted, always available for re-annotation)

---

## 10. PxeDataSource abstraction

`PxeDataSource` (`dataSource.ts`) wraps PXE to provide both note and receipt event access:

- **`NoteLogSource` interface**: `getNotes(filter)` → `NoteFacts[]`. Queries PXE with
  `ACTIVE_OR_NULLIFIED` to detect spend state.
- **`getReceiptEvent(opts)`**: fetches encrypted receipt events via `pxe.getPrivateEvents()`,
  decodes each via `decodeReceiptFromFields()`, returns the single event matching the given
  `noteHashInner`, or `undefined`.
- **`FakeDataSource`**: in-memory mock for unit tests. Includes reorg simulation helpers:
  `reactivateNote()`, `reappearNoteAtNewIndex()`, `simulateReorg(blockNumber)`.

---

## 11. Benchmark results

Gate count comparison between standard Wonderland Token and ObsidionToken using
`UNCONSTRAINED_ONCHAIN` event delivery:

```
Wonderland Token (baseline):
  Token:transfer_private_to_private    72,778 gates
  TOTAL                               603,194 gates

ObsidionToken (UNCONSTRAINED_ONCHAIN):
  ObsidionToken:transfer_private_to_private    83,727 gates
  TOTAL                                       614,143 gates

Overhead:
  Contract function: +10,949 gates (+15.0%)
  End-to-end total:  +10,949 gates (+1.8%)
```

The gate overhead covers: single merged capsule oracle load (16 fields), inlined
note-with-randomness logic (caller-provided randomness for `noteHashInner` precomputation), and
unconstrained event plaintext construction + tagging for both receipt and sender-change events.

For reference, with `CONSTRAINED_ONCHAIN` the contract function was 117,639 gates (+44,861 / +61.6%
overhead). Switching to `UNCONSTRAINED_ONCHAIN` saved ~34k gates (~76% of the overhead eliminated).

---

## 12. Mock status and production gaps

The following components are **mocked or absent** in the current implementation. Each must be
resolved before production deployment.

| Component                          | Current status                                                                       | Production requirement                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **P256 signer**                    | Barretenberg `Ecdsa` mock (`createMockP256Signer()`)                                 | Apple App Attest P256 key via Secure Enclave                                                   |
| **Enrollment check**               | Absent — no `isEnrolledUser()` call                                                  | L1 portal `isEnrolledUser(user_id)` check during receipt verification                          |
| **L1 interaction**                 | Absent — no L1 event binding                                                         | Deposit provenance: verify L1 transfer event via MPT proof. Withdrawal: L1 portal interaction  |
| **Backend interaction**            | Absent — no server communication                                                     | Receipt nullification backend, note-discovery relay server, SE key exchange                    |
| **Secure Enclave encryption**      | Absent — signatures are in plaintext in the encrypted event                          | Optional defense-in-depth; no longer primary mitigation (see §13.6, §14). Deferred past alpha. |
| **Migration**                      | Not implemented                                                                      | `migrate()` function with `user_id` binding, Merkle inclusion proof, tpk PoK                   |
| **Withdrawal lifecycle**           | Not implemented                                                                      | `withdraw_intent`, `withdraw_finalized` tracking in the local ledger                           |
| **Ledger entries journal**         | Not implemented                                                                      | Append-only journal for recomputing balances from events                                       |
| **`userId` domain separator**      | Absent — `computeUserId` uses `poseidon2Hash([tpkMHash, keyHash])` without separator | Add `SEP_USER_ID` constant for domain separation                                               |
| **Multi-device sync**              | Not considered                                                                       | Per-device SE keys, primary device designation, cross-device receipt sharing                   |
| **Receipt on-chain nullification** | Not implemented                                                                      | `push_nullifier(poseidon2Hash([DOMAIN_SEP, noteHashInner]))` in contract                       |
| **Certificate pinning**            | Not implemented                                                                      | HTTPS certificate pinning to prevent self-MITM on backend calls                                |

---

## 13. Known issues and open questions

### 13.1 Canonical byte encodings

The exact byte encoding for the receipt payload (`RECEIPT_PAYLOAD_V0`) is implemented and tested,
but the encodings for deposit-claim, withdraw, and migrate assertions are not yet locked.

### 13.2 Enrollment history (TOCTOU)

Receipt verification currently has no enrollment check at all (mocked out). When implemented, it
will check `isEnrolledUser(user_id)` "now" — but the sender may have been enrolled at send time and
de-enrolled by verification time, or vice versa. A point-in-time enrollment check (against a
historical Merkle root) would require enrollment snapshots on L1.

### 13.3 Receipt discovery coordination

The current approach assumes the recipient can discover and decrypt the receipt event corresponding
to a given `noteHashInner` using `pxe.getPrivateEvents()` with a known block range. In practice, the
recipient needs to know the approximate block range to query, and the PXE's tagging system must have
completed its handshake with the sender. This works in tests (both PXEs sync the same chain) but may
need a coordination mechanism (e.g., the note-discovery relay server) in production.

### 13.4 `chain-pruned` event hook

The `rollbackToBlock` method must be called synchronously with PXE's `chain-pruned` event. The
current implementation provides the method but does **not** wire it into the PXE synchronizer's
event stream. The app layer must implement this hook.

### 13.5 Sender-side accounting audit — implemented

Before sending, the app signs a `SenderChangeEvent` (ECDSA P256) binding
`recipientNoteHashInner + transferAmount + noteRandomness + identity fields`. The contract emits
this event encrypted to the sender. After mining, the sender (or full-reload rehydration) fetches
the event from chain, verifies the signature, and locates the change note by
`(txHash, noteRandomness)`. A per-tx conservation audit (`auditTxConservation`) verifies
`sum(spent inputs) == sum(transfers) + sum(change notes)`, catching SDK/contract bugs that inflate
change. Zero-change transfers skip the sender event entirely (no capsule, no emit).

**Custom-client defense**: a custom client without the App Attest key (or mock P256 signer in dev)
cannot forge a valid `SenderChangeEvent`. Self-minted notes will lack provenance and remain
`unknown` in the genuine iOS client.

### 13.6 Signature and key extraction — residual risk

**Receipt + signature extraction** remains possible in practice. A user can always perform a
self-transfer, decrypt the receipt event as the recipient, and obtain the P256 signature in
cleartext. There is no realistic way to prevent this within the Aztec encrypted-event model — the
recipient _must_ be able to decrypt, and in a self-transfer the sender _is_ the recipient.

**Secret key extraction** is also difficult to fully prevent. While on iOS we can store the Aztec
private key in iCloud Keychain and avoid exposing it in our UI, a web-based client (which we may
need for paylink claim flows where the user creates an account in a browser rather than in the
mobile app) makes extraction significantly easier — browser memory is inspectable via DevTools,
extensions, or JS injection.

**Why this is acceptable**: the two threats that signature/key extraction enables have been
addressed by other means:

| Threat                                       | Status                       | Mitigation                                                                                                                                                                                                 |
| -------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Threat 1: skip nullification (free-mint)** | Not a real inflation problem | Replaying the same `noteHashInner` doesn't create new value; recipient deduplicates, sender sees a stale non-nullified balance at worst.                                                                   |
| **Threat 2: inflate change note**            | Mitigated                    | On-chain `SenderChangeEvent` + per-tx conservation audit (§8.4c): verifies `sum(spent inputs) == sum(transfers) + sum(change notes)`. Custom clients cannot forge the event signature (App Attest / P256). |

Secure Enclave ECIES encryption of the receipt crypto fields (described in `SIGNATURE_SECURITY.md`)
remains a potential defense-in-depth layer but is **no longer the primary mitigation** and is not
required for alpha. On-chain receipt nullification (`push_nullifier`) is still worth implementing as
a cheap additional layer that blocks naive receipt replay independently of the client trust model.

### 13.7 Orphaned receipt garbage collection

Receipts are never deleted (they survive reorgs). If a receipt's note is permanently lost (tx never
re-included), the receipt becomes inert. No cleanup is required for correctness, but periodic GC may
be added for storage hygiene.

---

## 14. Security considerations

Covered in detail in `docs/state-migration/SIGNATURE_SECURITY.md`. Key points:

- **Provenance vs. soundness**: the receipt system proves WHO authorized the transfer, not WHETHER
  the ZK protocol executed correctly. These are orthogonal guarantees.
- **Signature/key extraction is a residual risk, not a blocking threat**: a user can extract their
  P256 signature via self-transfer, and key extraction is hard to prevent (especially in browser
  environments for paylink flows). However, the two attacks this enables are independently
  mitigated:
  - **Threat 1 (skip nullification)**: not a real inflation problem — replaying identical
    `noteHashInner` doesn't create new value.
  - **Threat 2 (inflate change note)**: mitigated by the sender-side `SenderChangeEvent` +
    `auditTxConservation` (§8.4), which locates change notes by `(txHash, noteRandomness)` and
    verifies `sum(spentInputs) === sum(transfers) + sum(change)`.
- **Defense layers** (in order of priority):
  1. **Sender-side conservation audit** — `auditTxConservation` +
     `markChangeNoteAuthoritativeBySenderChangeEvent`. Catches contract/SDK bugs and blocks
     change-note inflation. Implemented.
  2. **On-chain receipt nullification** — `push_nullifier(poseidon2(DOMAIN_SEP, noteHashInner))` in
     contract. Cheap (~1 nullifier), blocks naive receipt replay. Not yet implemented.
  3. **Off-chain backend nullification** — server-side `noteHashInner` tracking, independent of ZK
     trust domain. Not yet implemented.
  4. **Secure Enclave encryption** (optional) — ECIES double-encryption of crypto fields. No longer
     the primary mitigation; deferred past alpha. Does not help for paylinks or browser clients.

---

## 15. File map

| File                                                   | Purpose                                                                                                                                                              |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/obsidion_token/src/main.nr`                 | Contract: ReceiptEvent + SenderChangeEvent structs, transfer function, single merged capsule loading, dual event emission                                            |
| `contracts/obsidion_token/src/notes.nr`                | Re-exports `UintNote` from `aztec-nr/uint-note`                                                                                                                      |
| `contracts/obsidion_token/src/note_with_randomness.nr` | Inlined note creation with caller-provided randomness                                                                                                                |
| `contracts/obsidion_token/src/balance_set_receipt.nr`  | Balance set with `add_with_randomness()`                                                                                                                             |
| `src/appAttest/localLedger/types.ts`                   | `NoteAnnotation`, `ReceiptRecord`, `DepositRecord`, `L1DepositEvent`, `NoteFacts`, `BalanceResult`, `RehydrateResult`, `RehydrateDepositResult` types + Zod schemas  |
| `src/appAttest/localLedger/LocalLedgerDb.ts`           | Local ledger: receipt storage, deposit storage, sender-change-event annotation, L1-deposit annotation + rehydration, conservation audit, `rollbackToBlock`           |
| `src/appAttest/localLedger/dataSource.ts`              | `PxeDataSource` (notes + receipt events + sender-change events), `NoteLogSource` interface, `FakeDataSource`, `L1DataSource` (block number + deposit event scanning) |
| `src/appAttest/localLedger/receiptCrypto.ts`           | P256 signer, receipt + sender-change payload construction, signing, verification, byte-safe packing, merged `encodeTransferCapsule`                                  |
| `src/appAttest/localLedger/noteHash.ts`                | `computeUintNoteHashInner` for client-side precomputation (two-round Poseidon2)                                                                                      |
| `src/appAttest/localLedger/RECEIPT_FLOW.md`            | Detailed reference for encryption/discovery pipeline                                                                                                                 |
| `src/appAttest/localLedger/REORG_HANDLING.md`          | Refactor plan for `noteHashInner` re-keying and `rollbackToBlock`                                                                                                    |
| `docs/state-migration/SIGNATURE_SECURITY.md`           | Signature extraction threat analysis and SE encryption mitigation                                                                                                    |
| `test/localLedger/localLedgerIntegration.test.ts`      | Full E2E integration test (two-PXE sandbox, receipt + sender-change events)                                                                                          |
| `test/localLedger/depositIntegration.test.ts`          | Cross-chain deposit integration test (L1 deposit → L2 claim → annotate → rehydrate)                                                                                  |
| `test/localLedger/benchmark.test.ts`                   | Gate count comparison: Wonderland vs. ObsidionToken (1 merged capsule + 2 events)                                                                                    |
| `test/aztec/cross_chain_test_harness.ts`               | L1/L2 bridge test harness (token portal + bridge deployment, L1 minting, message passing)                                                                            |
| `src/appAttest/localLedger/LocalLedgerDb.test.ts`      | Unit tests with `FakeDataSource` (31 tests: receipt, sender-change event, rehydrate, conservation audit, reorg)                                                      |

---

## 16. Test coverage

### 16.1 Unit tests (`LocalLedgerDb.test.ts`) — 31 tests

| Category                    | Tests                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Receipt core**            | Happy path (P256 sig), wrong key rejection, missing receipt, amount mismatch, recipientUserId mismatch, senderKeyHash inconsistency, already-annotated rejection, idempotent re-annotation |
| **Deposit**                 | Deposit annotation by caller intent                                                                                                                                                        |
| **Balances**                | Nullified notes excluded, un-annotated notes excluded from authoritative, noteHashInner dedup                                                                                              |
| **Reorg**                   | `rollbackToBlock` deletes above cutoff, re-annotation after rollback, consecutive rollbacks, un-nullified note retains annotation, self-healing by hash, receipts survive rollback         |
| **SenderChangeEvent**       | Happy path (txHash + noteRandomness match), multi-transfer same tx (correct note selected), invalid signature rejected, pending when no note, idempotent re-annotation                     |
| **Rehydrate (full reload)** | Batch annotation from events, pending count when notes absent, failed count on bad sig                                                                                                     |
| **Conservation audit**      | Pass when conservation holds, throw on violation                                                                                                                                           |

### 16.2 Integration tests (`localLedgerIntegration.test.ts`) — 15 tests

| #     | Test                                                                                                                | Validates                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1     | Mint → `PxeDataSource` decodes correctly                                                                            | Note decoding from live PXE                 |
| 2     | Mint → deposit annotation → balance                                                                                 | `markNoteAuthoritativeDeposit` on real note |
| 3     | Transfer → recipient sees note with correct `noteHashInner`                                                         | Note hash precomputation round-trip         |
| 4     | Transfer → encrypted receipt event discovery + ECDSA P256 signature verification                                    | Full event pipeline                         |
| 5     | Transfer → full E2E: fetch event → store → annotate → authoritative balance                                         | Complete recipient flow                     |
| 6     | Sender → change note verified via `SenderChangeEvent` (txHash + noteRandomness linkage)                             | On-chain sender-event flow                  |
| 7     | Un-annotated note → `uxSpendable` but not `authoritativeSpendable`                                                  | Fresh ledger behavior                       |
| 8     | Zero-change transfer: mint → full-amount send → no SenderChangeEvent emitted                                        | Zero-change behavior                        |
| F1–F7 | Failure cases: wrong key, tampered amount, hash mismatch, userId mismatch, no receipt, bad noteIndex, re-annotation | Receipt rejection                           |

### 16.3 Deposit integration tests (`depositIntegration.test.ts`) — 5 tests

| #   | Test                                                               | Validates                                           |
| --- | ------------------------------------------------------------------ | --------------------------------------------------- |
| 1   | L1 deposit → L2 claim private                                      | Cross-chain bridge flow via `CrossChainTestHarness` |
| 2   | `PxeDataSource` sees claimed deposit note                          | Note visibility after L2 claim                      |
| 3   | `L1DataSource.getPrivateDepositEvents` returns deposit             | L1 event scanning                                   |
| 4   | `upsertDeposit` + `markNoteAuthoritativeDeposit` with `depositKey` | Initial deposit annotation flow                     |
| 5   | `rehydrateDepositNotes` matches L1 events to un-annotated L2 notes | Full-reload recovery heuristic                      |

### 16.4 Benchmark tests (`benchmark.test.ts`)

Profiles gate count for Wonderland Token vs. ObsidionToken `transfer_private_to_private`. Obsidion
case uses a single **merged** capsule (16 fields) and **two** event emissions.

---

## 17. Deviations from v2 and implementation plan

| Aspect                              | v2 doc / impl plan                                  | Actual implementation                                                                                 |
| ----------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Signature scheme                    | Schnorr over Grumpkin (`tsk_m`/`tpk_m`)             | ECDSA P256 (secp256r1) mock signer                                                                    |
| P256 key hash                       | `sha256(p256_pubkey_bytes)` → field                 | `poseidon2Hash(packBytesToFields(pubKey))`                                                            |
| `user_id` derivation                | `Poseidon2Sep(hash, tpkMHash, SEP_USER_ID)`         | `poseidon2Hash([tpkMHash, keyHash])` — no domain separator                                            |
| Receipt payload                     | 163 bytes (no `senderKeyHash`)                      | 195 bytes (adds `senderKeyHash`)                                                                      |
| Receipt emission                    | Raw `context.emit_private_log()`                    | Encrypted `self.emit(event).deliver_to()` via `#[event]` macro                                        |
| Event delivery                      | (not specified)                                     | `UNCONSTRAINED_ONCHAIN` (saves ~34k gates vs. constrained)                                            |
| Capsule size                        | 18 fields (dummy)                                   | 10 fields (real payload)                                                                              |
| Note randomness                     | aztec-nr managed internally                         | Caller-provided via inlined `create_and_deliver_note_with_randomness`                                 |
| aztec-nr code                       | Used upstream directly                              | Inlined `note_with_randomness.nr` + `balance_set_receipt.nr` due to `pub(crate)`                      |
| Data source naming                  | `noteSource.ts`, `NoteSource`, `PxeNoteSource`      | `dataSource.ts`, `NoteLogSource`, `PxeDataSource`                                                     |
| `PxeDataSource` scope               | Notes only                                          | Notes + `getReceiptEvent()` for receipt event lookup                                                  |
| Annotation primary key              | `noteIndex` (bigint → string)                       | `noteHashInner` (Fr hex string, reorg-stable)                                                         |
| `decidedAtCheckpoint`               | Optional                                            | Required (rollback boundary)                                                                          |
| `noteIndex` in annotation           | Primary key, required                               | Optional debug metadata                                                                               |
| Reorg handling                      | Listed as open gap                                  | `rollbackToBlock(N)` + idempotent re-annotation guard                                                 |
| Validation: `recipientUserId`       | Not specified                                       | Implemented (opt-in via `LocalLedgerDbOpts`)                                                          |
| Validation: `receiptId` cross-check | Not specified                                       | Removed — receipts are keyed by `noteHashInner`, making explicit cross-check unnecessary              |
| Validation: replay guard            | Dedupe on receipt upsert only                       | Removed — `noteHashInner` keying makes replay impossible (one receipt per note hash)                  |
| `ReceiptRecord` fields              | Schnorr-oriented (`senderTpkMHex`, `schnorrSigHex`) | P256-oriented (`senderPubKeyHex`, `ecdsaSigHex`, `senderKeyHash`)                                     |
| `computeBalances` lookup            | By `noteIndex`                                      | By `noteHashInner`                                                                                    |
| `getAnnotation` param               | `noteIndex: bigint`                                 | `noteHashInner: string`                                                                               |
| Change note annotation              | Blind `markNoteChangeNote({ noteIndex })`           | `markNoteChangeNote({ noteIndex, recipientNoteHashInner })` with `TransactionRecord` accounting audit |
| Sender-side tracking                | Not planned                                         | `TransactionRecord` KV map + `recordOutgoingTransfer` + `reconcilePendingTransfers`                   |
| `computeBalances` dedup             | Not planned                                         | `noteHashInner` dedup via `Set<string>` for `authoritativeSpendable`                                  |
| `rollbackToBlock` scope             | Annotations only                                    | Annotations + verified `TransactionRecord` reset to pending (preserves `changeNoteHashInner`)         |
| Change note identification          | Not planned                                         | Hash-based matching via `changeNoteHashInner` precomputed with shared `noteRandomness` (§7.1)         |
| Zero-change handling                | Not planned                                         | Auto-verification via input nullification check, no annotation needed                                 |
| `NoteLogSource` interface           | `getNotes` only                                     | `getNotes` + optional `getNoteByHash` for input nullification check                                   |
| Test count (unit)                   | 8 planned                                           | 37 implemented                                                                                        |
| `noteHash.ts`                       | Not planned                                         | Implements `computeUintNoteHashInner` (two-round Poseidon2 for `UintNote`)                            |
| `RECEIPT_FLOW.md`                   | Not planned                                         | Created (detailed encryption/discovery reference)                                                     |
| `REORG_HANDLING.md`                 | Not planned                                         | Created (reorg refactor plan and correctness proofs)                                                  |
| `SIGNATURE_SECURITY.md`             | Not planned                                         | Created (signature extraction threat model + SE mitigation)                                           |
