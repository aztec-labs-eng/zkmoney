# Nitro System Specification

# Overview

Nitro is a "training wheels" co-signer for private token operations on Aztec L2. An AWS Nitro
Enclave verifies on-chain state and co-signs every shield, transfer, and withdrawal — providing
guardrails against double-spending and fabricated notes during Aztec's early rollout. The co-signing
requirement can be switched off once the protocol matures.

The system has three parts:

- **Enclave** (TypeScript, runs inside AWS Nitro TEE) — verifies state proofs, enforces invariants,
  produces cryptographic signatures
- **L2 contracts** (Noir, runs on Aztec) — a private token (`AssertedToken`) and a signature gate
  (`AssertionGate`) that verify enclave signatures on-chain
- **L1 contracts** (Solidity, runs on Ethereum) — a bridge (`TrainingWheelsBridge`) that verifies
  enclave signatures when releasing withdrawn funds, and a registry (`EnclaveRegistry`) that tracks
  authorized enclave keys

---

# Why the Enclave Exists

Aztec's privacy model gives users private notes that only they can see. This creates a problem: a
malicious user could claim to have a deposit that doesn't exist, or spend the same note twice by
hiding it from the protocol. The enclave solves this by acting as a state-aware co-signer:

- For **deposits**: the enclave independently verifies the L1 deposit event before signing a note
  into existence
- For **transfers**: the enclave requires the user to disclose _all_ their notes (encrypted),
  verifies each one against the Merkle trees, checks that inputs equal outputs, and only then
  co-signs the new notes
- For **withdrawals**: same as transfer, plus the enclave co-signs the L1 withdrawal message

> No operation succeeds without both the user's authorization and the enclave's signature.

---

# Architecture

```
                        ┌─────────────────────────────────┐
                        │       AWS Nitro Enclave          │
                        │                                  │
                        │  ┌──────────┐  ┌──────────────┐ │
                        │  │ handler  │  │ grumpkin      │ │
  User / SDK ──vsock──► │  │ .ts      │  │ _schnorr.ts  │ │
                        │  └────┬─────┘  └──────────────┘ │
                        │       │                          │
                        │  ┌────▼─────┐  ┌──────────────┐ │
                        │  │ nodes.ts │  │ signing.ts   │ │
                        │  │ (BFT)   │  │ (secp256k1)  │ │
                        │  └────┬─────┘  └──────────────┘ │
                        └───────┼──────────────────────────┘
                                │
                    ┌───────────┴───────────┐
                    ▼                       ▼
          ┌─────────────────┐    ┌──────────────────┐
          │  Ethereum L1    │    │   Aztec L2        │
          │                 │    │                   │
          │ EnclaveRegistry │    │ AssertionGate     │
          │ TWBridge        │    │ AssertedToken     │
          └─────────────────┘    └──────────────────┘
```

---

# Data Model

## AssertedNote

The fundamental unit of private value. Unlike Aztec's standard `UintNote`, every note carries an
`assertion_hash` that binds it to the enclave verification that created it.

```
struct AssertedNote {
    amount: u128,
    assertion_hash: Field,
}
```

The note is stored in a `PrivateSet` owned by the recipient address. It becomes a leaf in Aztec's
note hash tree via:

```
poseidon2(amount, assertion_hash, owner, storageSlot, randomness)
```

with domain separator `116501019`.

---

## Assertion

An enclave-produced attestation that a note is valid. Created inside the enclave, consumed by
on-chain contracts.

```
Assertion {
    assertionType:      Root (0) | Transfer (1)
    noteHash:           bytes32       // Poseidon2 note hash
    amount:             uint64
    depositTxHash:      bytes32?      // only for Root assertions
    checkpoint:         uint64        // L2 block number at time of assertion
    enclaveSignature:   (r, s, v)     // secp256k1 ECDSA
    grumpkinSignature:  (s_lo, s_hi, e_lo, e_hi, pubkey, message, checkpoint, nullifier)
}
```

Two hashes are derived from each assertion:

**Content hash** — stored in the note's `assertion_hash` field. Excludes `noteHash` to avoid
circularity.

```
keccak256(type || amount || [depositTxHash] || checkpoint)
```

**Signing hash** — includes `noteHash`, used for secp256k1 and Schnorr signing.

```
keccak256(type || noteHash || amount || [depositTxHash] || checkpoint)
```

---

## Encrypted Note Bundle

For transfers and withdrawals, the user must prove they are disclosing all their notes. They package
every note they own into an `EncryptedNoteBundle`:

```
EncryptedNoteBundle {
    encryptedNotes:         bytes[]        // each encrypted for the enclave's viewing key
    noteStatuses:           NoteStatus[]   // parallel: unspent (Merkle proof) or spent (nullifier proof)
    highestTagIndex:        uint32         // the index N of the last tag
    userPublicKeyX/Y:       bytes32        // user's Grumpkin pubkey for ECDH
    tokenContractAddress:   bytes32        // for tag siloing
}
```

**Encrypted note wire format:**

`ephemeral_pk_x (32) || ephemeral_pk_y (32) || nonce (12) || ciphertext + poly1305_tag`

**Plaintext format (236 bytes):**

| Field          | Size     |
| -------------- | -------- |
| tagIndex       | 4 bytes  |
| amount         | 8 bytes  |
| assertionHash  | 32 bytes |
| owner          | 32 bytes |
| storageSlot    | 32 bytes |
| randomness     | 32 bytes |
| noteHash       | 32 bytes |
| uniqueNoteHash | 32 bytes |
| nullifier      | 32 bytes |

---

# Cryptographic Primitives

## Grumpkin Schnorr Signatures

Used for L2 assertion verification. A Schnorr variant over the Grumpkin curve (y² = x³ − 17, defined
over BN254's base field) with a Poseidon2 challenge hash.

### Signing (enclave, TypeScript)

```
k = random Grumpkin scalar
R = k * G
e = poseidon2([R.x, PK.x, PK.y, message, checkpoint, nullifier], separator=0)
s = k - e * sk  (mod Grumpkin order)
output: (s_lo, s_hi, e_lo, e_hi)  — each scalar split into 128-bit halves
```

### Verification (on-chain, Noir)

```
R = s*G + e*PK
e' = poseidon2([R.x, PK.x, PK.y, message, checkpoint, nullifier], separator=0)
e_field = e_lo + e_hi * 2^128
assert e' == e_field
```

The challenge hash commits to `checkpoint` and `nullifier`, binding the signature to a specific L2
state window and preventing replay.

---

## secp256k1 ECDSA

Used for L1 bridge verification. The enclave signs the assertion hash (for general assertions) or
the withdrawal hash (for withdrawals) with recoverable ECDSA.

The L1 bridge uses `ecrecover` to recover the signer address and checks it against the
`EnclaveRegistry`.

Signatures use `lowS: true` (EIP-2 compliant) and the raw hash (no EIP-191 prefix).

---

## Note Encryption

Notes are encrypted for the enclave's viewing key using:

1. **Grumpkin ECDH** — sender generates an ephemeral keypair, computes
   `shared_point = ephemeral_sk * enclave_viewing_pk`
2. **Key derivation** — `symmetric_key = keccak256(shared_point.x)`
3. **Encryption** — ChaCha20-Poly1305 with a random 12-byte nonce

The enclave decrypts by computing `shared_point = viewing_sk * ephemeral_pk`.

---

## Sequential Tagging

Each note emits a "tag" derived from a per-user shared secret. Tags form a contiguous sequence 0, 1,
2, ... enabling the enclave to verify completeness.

```
shared_secret  = poseidon2(ECDH(enclave_viewing_sk, user_pk).x, user_pk.y)
tag_i          = poseidon2(shared_secret, i)
siloed_tag_i   = poseidon2([tokenContractAddress, tag_i], separator=2769976252)
```

The siloed tag is emitted as the first field of a private log, matching how the Aztec kernel
processes private log first fields.

---

## Hash Functions Summary

| Function  | Where       | What For                                                                                                 |
| --------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| Keccak256 | Enclave, L1 | Assertion hashes, withdrawal hashes, ECDH key derivation                                                 |
| Poseidon2 | Enclave, L2 | Note hashes (sep=116501019), Schnorr challenge (sep=0), tags, Merkle trees, log siloing (sep=2769976252) |
| SHA256    | L2          | L2→L1 message content (Aztec protocol requirement)                                                       |

---

## Merkle Trees

The enclave verifies two Aztec state trees:

**Note hash tree** — standard Merkle tree. Inclusion proves a note exists.

- Leaf = `uniqueNoteHash`
- Internal nodes = `poseidon2([left, right])`

**Nullifier tree** — indexed Merkle tree. Non-inclusion proves a note is unspent.

- The enclave finds the "low leaf" whose range contains the target nullifier
- Verifies `lowLeaf.value < nullifier < lowLeaf.nextValue`
- Leaf hash = `poseidon2([value, nextValue, nextIndex])`

---

# Token Flows

## Shield (Deposit: L1 → L2)

> Convert an L1 ERC20 deposit into a private L2 note.

### Step 1 — User deposits on L1

An ERC20 transfer to the portal contract emits a deposit event.

### Step 2 — User sends a Deposit request to the enclave

Contains:

- `depositTxHash` — the L1 transaction hash
- `notePreimage` — desired note fields (amount, owner, storageSlot, randomness)
- `amount` — the deposited amount

### Step 3 — Enclave verifies the deposit

- Queries multiple L1 nodes for the transaction receipt (BFT consensus: `floor(2N/3)+1` must agree)
- Extracts the deposit event and verifies `event.amount == request.amount == preimage.amount`

### Step 4 — Enclave builds the assertion

- Computes `assertionContentHash = keccak256(Root || amount || depositTxHash || checkpoint)` and
  reduces to BN254 Fr
- Sets `preimage.assertionHash = contentHash`
- Computes `noteHash = poseidon2(amount, contentHash, owner, storageSlot, randomness)`
- Computes `assertionHash = keccak256(Root || noteHash || amount || depositTxHash || checkpoint)`

### Step 5 — Enclave signs

- **secp256k1 ECDSA** over the assertion hash
- **Grumpkin Schnorr** over `(reduceToFr(assertionHash), checkpoint, nullifier)` where
  `nullifier = reduceToFr(depositTxHash)`
- The nullifier is deterministic per deposit — if two enclave instances process the same deposit,
  they produce identical signatures and only one can land on-chain

### Step 6 — SDK submits to L2

Calls `AssertedToken.shield(...)`:

- **Private execution:** inserts `AssertedNote{amount, assertion_hash}` into the recipient's balance
  set, emits a tagged private log
- **Enqueued public call:** `verify_and_increase_supply()` → calls
  `AssertionGate.verify_assertion()` which verifies the Schnorr signature, checks the enclave is
  registered, checks the checkpoint is fresh (within 100 blocks), and records the nullifier to
  prevent replay. Then increases total supply.

---

## Transfer (L2 → L2)

> Move private value between Aztec accounts.

### Step 1 — User builds an encrypted note bundle

The user encrypts ALL their notes for the enclave's viewing key and attaches status proofs (Merkle
proofs for unspent, nullifier proofs for spent).

### Step 2 — User sends a Transfer request to the enclave

Contains:

- `bundle` — the encrypted note bundle
- `inputNoteProofs` — state proofs for the notes being spent
- `outputs` — recipient and amounts for new notes
- `aztecBlockHeader` — the L2 block header used for proof verification

### Step 3 — Enclave verifies block freshness

Queries Aztec nodes for the latest block number. Rejects if the request's block is behind the latest
(prevents using outdated state).

### Step 4 — Enclave verifies bundle completeness

- Decrypts every note using ECDH + ChaCha20-Poly1305
- Derives the per-user tagging secret from the user's public key
- Verifies tags form a contiguous sequence 0..N with no gaps
- Verifies each tag exists on-chain (siloed with the contract address)
- Verifies tag N+1 does NOT exist — proving the user disclosed everything
- Checks every note's `assertionHash` is non-zero (was previously blessed by an enclave)
- For unspent notes: verifies note hash Merkle inclusion + nullifier non-inclusion
- For spent notes: verifies nullifier inclusion

### Step 5 — Enclave verifies block header

Queries multiple Aztec nodes for the block header at the specified L2 block (BFT consensus).
Compares `noteHashTreeRoot` and `nullifierTreeRoot` against the request's header.

### Step 6 — Enclave verifies inputs are in the bundle

Each input note's hash must appear in the set of verified unspent notes from step 4.

### Step 7 — Enclave checks value conservation

`sum(input amounts) == sum(output amounts)`

### Step 8 — Enclave signs each output

- Builds an assertion (type=Transfer) for each output note
- Computes content hash, note hash, assertion hash
- Signs with secp256k1 + Grumpkin Schnorr
- Derives deterministic nullifier:
  `reduceToFr(keccak256(inputNoteHash_0 || ... || inputNoteHash_n || outputIndex))`

### Step 9 — SDK submits to L2

Calls `AssertedToken.transfer(...)`:

- **Private execution:** pops input notes via `_subtract_balance`, inserts recipient note and change
  note (if any), emits tagged logs
- **Enqueued public calls:** `verify_assertion_internal()` for each output note →
  `AssertionGate.verify_assertion()`

---

## Unshield (Withdrawal: L2 → L1)

> Burn a private L2 note and release funds on L1.

### Step 1 — User builds bundle and sends a Withdraw request

Contains:

- `bundle` — encrypted note bundle (same as transfer)
- `inputNoteProof` — state proof for the note being spent
- `withdrawal` — message with `{userAddress, amount, destination, nonce}`
- `changeOutput` — output for the change note (if any)
- `aztecBlockHeader` — L2 block header

### Step 2 — Enclave performs the same verifications as Transfer

Freshness, bundle completeness, block header consensus, input in bundle.

### Step 3 — Enclave computes change

`change = input_amount - withdrawal_amount`

### Step 4 — Enclave builds change assertion (if change > 0)

- Same flow as a transfer output
- Nullifier: `reduceToFr(keccak256(inputNoteHash || 0x00000000))`

### Step 5 — Enclave builds withdrawal "virtual" assertion

- This assertion doesn't correspond to a real note — it exists purely for the gate's Schnorr
  verification of the withdrawal
- The message is `reduceToFr(keccak256(user(20) || amount(32) || destination(20) || nonce(32)))` —
  matching the L1 bridge's hash
- Nullifier: `reduceToFr(keccak256(inputNoteHash || 0x00000001))`

### Step 6 — Enclave signs the L1 withdrawal message

secp256k1 ECDSA for the bridge.

### Step 7 — SDK submits to L2

Calls `AssertedToken.unshield(...)`:

- **Private execution:** pops input note, inserts change note (if any)
- **L2→L1 message:** `sha256_to_field(sender(32) || amount(32) || recipient(32) || nonce(32))` sent
  via `message_portal`
- **Enqueued public call:** `verify_and_decrease_supply()` → gate verifies withdrawal Schnorr
  signature, decreases total supply

### Step 8 — User claims on L1

Calls `TrainingWheelsBridge.processWithdrawal(user, amount, destination, nonce, enclaveSignature)`:

- Bridge computes `keccak256(abi.encodePacked(user, amount, destination, nonce))`
- Recovers signer via `ecrecover`, checks it is a registered enclave
- Records nonce in `usedNonces` to prevent replay
- Emits `WithdrawalProcessed` event (fund transfer logic TBD)

---

# On-Chain Contracts

## AssertionGate (Noir, L2)

The central verification contract on L2. All enclave-signed operations route through it.

### State

- `admin: AztecAddress` — can register/revoke enclaves
- `enclaves: Map<AztecAddress, bool>` — registered enclave keys
- `used_nullifiers: Map<Field, bool>` — prevents assertion replay

### Core function — verify_assertion

```
fn verify_assertion(
    pub_key_x, pub_key_y,       // Grumpkin public key
    sig_s_lo, sig_s_hi,         // Schnorr s scalar (split 128-bit)
    sig_e_lo, sig_e_hi,         // Schnorr e scalar (split 128-bit)
    message,                     // assertionHash or withdrawalHash as Fr
    checkpoint,                  // L2 block number
    nullifier,                   // unique per assertion
    enclave_address,             // must be registered
)
```

### Verification steps

1. Reconstruct pubkey point, verify it is on Grumpkin curve (`y² = x³ - 17`), not at infinity
2. Verify `s` and `e` are non-zero
3. Compute `R = s*G + e*PK` via multi-scalar multiplication
4. Compute challenge `e' = poseidon2([R.x, PK.x, PK.y, message, checkpoint, nullifier], sep=0)`
5. Verify `e' == e_lo + e_hi * 2^128`
6. Verify enclave is registered
7. Verify checkpoint freshness: `checkpoint <= current_block < checkpoint + 100`
8. Verify nullifier is unused, then mark it used

---

## AssertedToken (Noir, L2)

A private token contract. All private balances are stored as `AssertedNote` values in per-user
`PrivateSet`s.

### Functions

| Function                     | Visibility        | Description                                                                                                 |
| ---------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `shield`                     | private           | Create a note from a deposit. Enqueues `verify_and_increase_supply`.                                        |
| `transfer`                   | private           | Move value between accounts. Pops inputs, inserts outputs. Enqueues `verify_assertion_internal` per output. |
| `unshield`                   | private           | Burn a note for L1 withdrawal. Sends L2→L1 message. Enqueues `verify_and_decrease_supply`.                  |
| `_subtract_balance`          | internal private  | Recursively pops notes until the required amount is covered.                                                |
| `verify_and_increase_supply` | public, only_self | Calls gate, then increments `total_supply`.                                                                 |
| `verify_and_decrease_supply` | public, only_self | Calls gate, then decrements `total_supply`.                                                                 |
| `verify_assertion_internal`  | public, only_self | Calls gate (for transfer outputs).                                                                          |
| `balance_of_private`         | utility           | Unconstrained view of a user's private balance.                                                             |

### Note lifecycle

- **Created** by `shield` or as outputs of `transfer`/`unshield` (change)
- **Consumed** by `_subtract_balance` via `pop_notes` (Aztec nullifies them automatically)
- Each note carries `assertion_hash` linking it to the enclave verification that authorized it

---

## TrainingWheelsBridge (Solidity, L1)

Processes L2→L1 withdrawals with optional enclave co-signature.

### State

- `owner` — admin who can toggle training wheels
- `trainingWheelsEnabled` — when true, enclave signature is required
- `registry` — pointer to `EnclaveRegistry`
- `usedNonces` — replay protection

### processWithdrawal logic

1. Check nonce hasn't been used; mark it used
2. If training wheels enabled:
   - Compute `hash = keccak256(abi.encodePacked(user, amount, destination, nonce))`
   - Recover signer from signature via `ecrecover`
   - Verify signer is a registered enclave
3. Emit `WithdrawalProcessed` event

> When training wheels are disabled, the function succeeds without any signature check.

---

## EnclaveRegistry (Solidity, L1)

Simple admin-managed registry of authorized enclave signing keys.

- `registerEnclave(address, pcr0)` — owner-only, stores enclave address + PCR0 measurement
- `revokeEnclave(address)` — owner-only, deactivates an enclave
- `isRegisteredEnclave(address)` — view, checked by the bridge

---

# Enclave Internals

## Request Handler

The enclave listens on vsock port 5000. The handler dispatches on request type:

```
handleRequest(state, request) → EnclaveResponse
  ├── Deposit  → handleDeposit
  ├── Transfer → handleTransfer
  └── Withdraw → handleWithdraw
```

All handlers follow the same pattern: **verify inputs → build assertions → sign → return.**

---

## Node Consensus

The enclave never trusts a single node. Every external query fans out to N endpoints and requires
`floor(2N/3)+1` agreement.

```
queryWithConsensus(endpoints, queryFn, resultKey) → T
  - Sends query to all endpoints in parallel
  - Groups results by resultKey(result)
  - Returns the first result that reaches threshold
  - Throws NodeConsensusError if no consensus
```

**L1 queries:**

- Deposit events (by tx hash)
- Checkpoint (latest L2 block + 1)

**Aztec node queries:**

- Block headers (tree roots)
- Latest block number
- Tag existence

---

## Bundle Verification

The most complex verification, used by both transfer and withdraw.

1. **Decrypt** all notes in the bundle using ECDH + ChaCha20-Poly1305
2. **Derive tagging secret** from ECDH between enclave viewing key and user's public key
3. **Check tag sequence** — indices must be exactly 0, 1, 2, ..., N with no gaps
4. **Check each tag on-chain** — the siloed tag must exist in Aztec's private log index
5. **Check assertionHash** — every note must have a non-zero assertion hash (was previously
   enclave-blessed)
6. **Check note status proofs:**
   - Unspent: Merkle inclusion of `uniqueNoteHash` + nullifier non-inclusion
   - Spent: nullifier inclusion in the nullifier tree
7. **Check tag N+1 doesn't exist** — queries Aztec nodes; if it does, the user omitted notes

The returned set of verified unspent note hashes is used to ensure input notes are part of the
disclosed bundle.

---

## Deterministic Nullifiers

To handle multiple enclave instances processing the same request, nullifiers are derived
deterministically:

| Operation         | Nullifier                                                                     |
| ----------------- | ----------------------------------------------------------------------------- |
| Deposit           | `reduceToFr(depositTxHash)`                                                   |
| Transfer output i | `reduceToFr(keccak256(inputNoteHash_0 \|\| ... \|\| inputNoteHash_n \|\| i))` |
| Withdrawal change | `reduceToFr(keccak256(inputNoteHash \|\| 0x00000000))`                        |
| Withdrawal        | `reduceToFr(keccak256(inputNoteHash \|\| 0x00000001))`                        |

Two enclave instances processing the same request will produce identical assertions. Only one can
succeed on-chain because the `AssertionGate` records used nullifiers.

---

## Enclave Keys

The enclave holds three keypairs:

| Key               | Curve     | Purpose                                       |
| ----------------- | --------- | --------------------------------------------- |
| `signingKey`      | secp256k1 | ECDSA signatures for L1 bridge and assertions |
| `grumpkinKeypair` | Grumpkin  | Schnorr signatures for L2 gate verification   |
| `viewingKeypair`  | Grumpkin  | ECDH for note decryption and tag derivation   |

---

# Security Invariants

These are the properties the system is designed to maintain:

**No unbacked notes.** Every `AssertedNote` on L2 traces back to either a verified L1 deposit or a
chain of enclave-signed transfers.

**No double-minting.** Each L1 deposit can produce at most one L2 note (enforced by deterministic
deposit nullifiers).

**No double-spending.** The enclave requires full note disclosure (bundle completeness) and verifies
Merkle state proofs before signing. On-chain, Aztec's note nullification prevents a popped note from
being used again.

**Value conservation.** The enclave verifies `sum(inputs) == sum(outputs)` for every transfer. The
on-chain `total_supply` tracking provides a secondary check.

**No assertion replay.** Each assertion's Schnorr signature commits to a unique nullifier recorded
on-chain. Submitting the same assertion twice fails.

**No withdrawal replay.** L1 nonces are tracked in `usedNonces`. L2 withdrawal assertions have
unique nullifiers.

**Freshness.** The `AssertionGate` rejects assertions with checkpoints more than 100 blocks old. The
enclave rejects requests using stale L2 blocks.

**Enclave authorization.** Only registered enclaves can produce valid signatures. Revocation is
immediate on both L1 and L2.

---

# Cross-Domain Consistency Requirements

Several computations must produce identical results across TypeScript, Noir, and Solidity:

| Computation            | TypeScript                        | Noir                  | Solidity           |
| ---------------------- | --------------------------------- | --------------------- | ------------------ |
| Note hash              | `computeNoteHash()` via Poseidon2 | `AssertedNote` derive | —                  |
| Schnorr sign/verify    | `grumpkinSchnorrSign()`           | `verify_assertion()`  | —                  |
| Withdrawal hash        | `withdrawalHash()` via keccak256  | —                     | `abi.encodePacked` |
| L2→L1 message          | —                                 | `sha256_to_field()`   | —                  |
| Poseidon2              | `@aztec/foundation`               | Noir stdlib           | —                  |
| Assertion content hash | `assertionContentHash()`          | —                     | —                  |
| Assertion signing hash | `assertionHash()`                 | —                     | —                  |

### Encoding details that must match exactly

**Withdrawal hash (104 bytes):**

`user (20 bytes) || amount (32 bytes, uint256 BE) || destination (20 bytes) || nonce (32 bytes, uint256 BE)`

Amounts and nonces are encoded as `uint64` right-aligned in `uint256` (first 24 bytes zero).

**L2→L1 message (128 bytes):**

`sender (32) || amount (32) || recipient (32) || nonce (32)`

Hashed with `sha256_to_field`.

---

The problem

V2's transfer flow requires the transactor to:

1. Present an encrypted bundle of ALL their notes with sequential tags
2. Enclave verifies bundle completeness, Merkle proofs, value conservation
3. Enclave co-signs the output notes

This works for peer-to-peer transfers. But paylinks have contract-held notes:

- Deposit (sender → escrow): Works fine — it's just a transfer where one output goes to a contract
  address. The enclave signs assertions for the escrow note + change note.
- Claim (escrow → claimer): Breaks. The paylink contract calls transfer(escrow, claimer, amount).
  But the escrow contract can't talk to the enclave, can't present a note bundle, doesn't have
  sequential tags, doesn't have a viewing key. Nobody can satisfy V2's bundle verification for the
  escrow's note.
- Refund (escrow → sender): Same problem.

What the Portal doc solved with escrow_anchor_hash

In the attested ledger approach, provenance is client-side. The escrow_anchor_hash serves two
purposes:

1. Funding anchor — links the claim receipt back to the specific deposit, proving the escrow was
   funded by a legitimate enrolled device
2. Lookup key — lets the claimer find and verify the deposit RecipientEvent in the escrow's
   bearer-readable logs

This was needed because the claimer's own signature alone only proves "I received this" — it says
nothing about whether the funding was legitimate (the inflated-paylink attack in §36.1).

Does V2 need something equivalent?

Yes, but the shape is different because the trust model is different. In V2, the enclave is the
authority, not client-side receipts. So the enclave needs a new flow type for escrow operations.
Something like:

Escrow-aware request type

EscrowClaim / EscrowRefund request: - escrowNoteHash // the note the escrow contract holds -
escrowNoteAssertion // the assertion from the original deposit - escrowMerkleProof // prove the
escrow note exists and is unspent - outputPreimage // claimer/refunder + amount - paylinkAddress //
the specific paylink contract

The enclave would:

1. Verify the escrow note exists and is unspent (Merkle + nullifier proof, same as bundle
   verification but for a single note)
2. Verify the escrow note's assertion signature is valid (proving the deposit was enclave-blessed —
   this is the V2 equivalent of escrow_anchor_hash verification)
3. Verify value conservation: escrow note amount == output amount
4. Skip bundle completeness — the escrow is a contract, not a user. It holds exactly one note per
   paylink instance, which is verifiable from the contract structure
5. Sign output assertions for the claimer/refunder

The key parallel to escrow_anchor_hash: step 2 — the enclave verifies the deposit-time assertion
before blessing the claim output. Without this, an attacker could exploit a soundness bug to create
a fake escrow note with inflated funds, claim it, and the enclave would happily sign the payout
because it has no way to know the escrow note itself was illegitimate.

What's different from the Portal doc

┌─────────────────────────────────┬──────────────────────────────────────────────────────────────────────┬─────────────────────────────────────────────┐
│ Concern │ Portal (attested ledger) │ V2 (enclave) │
├─────────────────────────────────┼──────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ Who verifies deposit legitimacy │ Claimer's SDK, client-side │ Enclave, server-side │
├─────────────────────────────────┼──────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ How │ escrow_anchor_hash → lookup deposit RecipientEvent → verify P256 sig │ Verify deposit
assertion signature directly │
├─────────────────────────────────┼──────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ Bundle completeness for escrow │ N/A (no bundles) │ Must be relaxed/skipped for contracts │
├─────────────────────────────────┼──────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ Migration accounting │ Unclaimed paylinks → sender's migratable balance │ Same concept still
applies │
└─────────────────────────────────┴──────────────────────────────────────────────────────────────────────┴─────────────────────────────────────────────┘

The concept is the same — you need to trace provenance through the escrow back to the deposit. The
mechanism differs because V2 has a centralized verifier (the enclave) rather than distributed
client-side verification.
