# Nitro Training Wheel Spec V2.

## 1. Problem

Aztec’s ZK circuits may contain soundness bugs during alpha. A bug could let a user fabricate a
validity proof for an invalid state transition — inflating balances, creating value from nothing, or
double-spending notes. The L1 bridge pools all depositor funds; a single exploit drains everyone.

## 2. Core design

Every note carries a hash of a signed assertion from a Nitro Enclave attesting it was created by a
value-conserving transaction. Assertions chain: each output assertion is signed only after verifying
the enclave’s own signature on every consumed input (via its `assertionHash` field, signature
recovery against the L1 registry, and Merkle state proofs), and every chain anchors to a public L1
deposit.

The enclave is stateless. It cross-references a supermajority of N independent nodes — both Ethereum
L1 nodes (for deposit events, block data, and enclave registry lookups) and Aztec L2 nodes (for
block headers, Merkle tree roots, tag data, and transaction effects) — requiring `floor(2N/3) + 1`
agreement with automatic retry on transient failures. No single node is trusted. Users provide an
encrypted note bundle containing all their notes (encrypted for the enclave’s viewing key) along
with the assertion and L2 transaction hash for each note, so the enclave can verify completeness,
assertion signatures, and transaction binding against L2 nodes. Each enclave signature is a
transitive guarantee — it attests that the entire lineage back to the original L1 deposit was valid
at the time of signing.

Double-spend prevention across multiple enclaves uses a deterministic nullifier —
`poseidon2(taggingSecret, checkpoint, outputIndex)` for transfers, or `reduceToFr(depositTxHash)`
for deposits — included in the signed assertion. A public function on Aztec L2 (`AssertionGate`),
executed within the AVM, enforces nullifier uniqueness by storing the nullifier.

## 3. Assertions

### 3.1 Root assertions (deposits)

Every chain starts with an L1 deposit. The user calls
`TrainingWheelsBridge.depositToAztec(amount, secretHash)` on L1, which transfers ERC20 tokens into
the bridge and sends an L1-to-L2 message via the Aztec Inbox (`inbox.sendL2Message`). The user then
requests a root assertion from any enclave. The enclave queries multiple L1 nodes for the deposit
transaction receipt, extracts the `Deposit(uint256,bytes32,bytes32,uint256)` event, and verifies the
amount matches the request. It computes the assertion content hash (including a transcript hash
binding the assertion to this specific deposit), sets it as the note’s `assertionHash`, computes the
Poseidon2 note hash, and signs a root assertion referencing the deposit tx hash. This anchor is not
subject to soundness bugs — L1 deposit events are public and verifiable.

On L2, the user calls `AssertedToken.shield(to, amount, secret, messageLeafIndex)` which consumes
the L1-to-L2 message (proving the deposit happened on L1) and creates a private note with the
enclave’s assertion hash. Both the L1-to-L2 message consumption and the enclave assertion gate check
must pass.

### 3.2 Transfer assertions

When a user transacts, the enclave produces a transfer assertion for each output note, attesting
that inputs had valid assertions (signed by registered enclaves, verified against the L1 registry)
and that outputs conserve value. Each assertion includes a transcript hash binding it to the exact
input nullifiers consumed in the transaction. Crucially, the enclave’s signature is a transitive
guarantee: it verified the full state at signing time, so the recipient only needs to hold the
latest assertion. A note that has changed hands 50 times carries one assertion, not 50.

### 3.3 Contents

```tsx
interface Assertion {
  assertionType: AssertionType // 0 = Root (L1 deposit), 1 = Transfer
  noteHash: Uint8Array // 32 bytes - Poseidon2 note hash
  amount: bigint // token amount
  depositTxHash: Uint8Array | null // 32 bytes for Root assertions, null for Transfer
  checkpoint: bigint // L2 epoch number: floor((latestL2Block+1) / 5)
  transcriptHash: Uint8Array | null // 32 bytes - binds assertion to creating transaction
  transcriptNullifiers: Uint8Array[] | null // raw nullifiers for downstream verification
  enclaveSignature: Signature // secp256k1 ECDSA sig (r, s, v) for L1 bridge
  grumpkinSignature?: {
    // Schnorr sig for L2 gate verification
    sLo: Uint8Array // 32 bytes - lower 128 bits of s
    sHi: Uint8Array // 32 bytes - upper 128 bits of s
    eLo: Uint8Array // 32 bytes - lower 128 bits of e
    eHi: Uint8Array // 32 bytes - upper 128 bits of e
    publicKeyX: Uint8Array // 32 bytes - Grumpkin x-coord
    publicKeyY: Uint8Array // 32 bytes - Grumpkin y-coord
    message: Uint8Array // 32 bytes - assertionHash as BN254 Fr
    checkpoint: Uint8Array // 32 bytes - checkpoint as BN254 Fr
    nullifier: Uint8Array // 32 bytes - replay protection
  }
}
```

Two hashes are derived from each assertion:

**Content hash** — stored in the note’s `assertion_hash` field. Excludes `noteHash` to avoid
circularity (note hash depends on assertion hash). Includes the transcript hash.

```
keccak256(type(1) || amount(8 BE) || [depositTxHash(32)] || checkpoint(8 BE) || [transcriptHash(32)])
```

Reduced to BN254 Fr via modular reduction before being set in the note preimage.

**Signing hash** — includes `noteHash`, used for secp256k1 ECDSA and Grumpkin Schnorr signing.

```
keccak256(type(1) || noteHash(32) || amount(8 BE) || [depositTxHash(32)] || checkpoint(8 BE) || [transcriptHash(32)])
```

### 3.4 Transcript hash

The transcript hash binds each assertion to the exact transaction that created the note, preventing
note injection attacks where a malicious user includes notes from unrelated transactions.

| Operation  | Transcript hash                                              | Nullifiers stored                           |
| ---------- | ------------------------------------------------------------ | ------------------------------------------- |
| Deposit    | `keccak256(depositTxHash)`                                   | `[depositTxHash]`                           |
| Transfer   | `keccak256(inputNullifier_0 \|\| ... \|\| inputNullifier_n)` | `[inputNullifier_0, ..., inputNullifier_n]` |
| Withdrawal | `keccak256(inputNullifier)`                                  | `[inputNullifier]`                          |

The transcript hash is signed into the assertion (via the content hash). The raw nullifiers
(`transcriptNullifiers`) are stored alongside the assertion so downstream verification can recompute
the transcript and verify each nullifier against the L2 transaction that created the note.

### 3.5 Transaction verification at bundle time

When the enclave verifies a bundle, it can optionally verify each note against the actual L2
transaction that created it. The bundle includes the L2 `txHash` for each note. The enclave queries
`node_getTxEffect(txHash)` on L2 nodes (with BFT consensus) and verifies:

1. The note’s `uniqueNoteHash` appears in `txEffect.noteHashes` — proves the transaction actually
   created this note.
2. The assertion’s `transcriptNullifiers` match `txEffect.nullifiers` — proves the claimed inputs
   were consumed in that specific transaction.
3. The recomputed `transcriptHash` from `transcriptNullifiers` matches the signed `transcriptHash` —
   proves the transcript wasn’t tampered with.

### 3.6 On-chain assertion delivery

Each assertion carries two signatures with distinct purposes:

- **secp256k1 (`enclaveSignature`)** — the per-note enclave signature. Signs
  `assertionHash(assertion)` which includes the `noteHash` and `transcriptHash`, binding the enclave
  to this specific note and its creating transaction.
- **Grumpkin Schnorr (`grumpkinSignature`)** — the anti-replay signature. Signs
  `(assertionHash, checkpoint, nullifier)` and is verified on-chain by the L2 `AssertionGate`. The
  nullifier prevents replay.

The per-note secp256k1 signature and assertion metadata are emitted on-chain in the private log
alongside each note, so recipients can reconstruct full assertions by syncing from the chain. The
private log layout (7 fields per note) is:

| Index | Field             | Description                                    |
| ----- | ----------------- | ---------------------------------------------- |
| 0     | `tag`             | Siloed note tag for indexing                   |
| 1     | `k1_sig_r`        | secp256k1 signature r component (as Field)     |
| 2     | `k1_sig_s`        | secp256k1 signature s component (as Field)     |
| 3     | `k1_sig_v`        | secp256k1 recovery id (27 or 28)               |
| 4     | `assertion_type`  | 0 = Root, 1 = Transfer                         |
| 5     | `deposit_tx_hash` | L1 deposit tx hash (0 for Transfer assertions) |
| 6     | `checkpoint`      | L2 epoch number                                |

### 3.7 Passing assertions between users

When Alice sends to Bob, the enclave signs assertions for all outputs. The per-note secp256k1
signature and assertion metadata are emitted in the private log on-chain. Bob syncs his assertions
from the chain — the assertion is proof that the enclave verified the complete lineage. Bob does not
need any parent assertions.

## 4. Per-transaction flow

The user connects to any attested enclave over TLS and submits an encrypted request containing: an
encrypted note bundle (all the user’s notes encrypted for the enclave’s viewing key, each with its
assertion and L2 tx hash), state proofs for input notes, output descriptions, and the current L2
block header.

The enclave:

1. **Verifies block freshness.** Queries Aztec nodes for the latest L2 block number. Rejects if the
   request’s block is behind the latest.
2. **Verifies bundle completeness.** Decrypts all notes using its viewing key via Grumpkin ECDH +
   ChaCha20-Poly1305. Derives the per-user tagging secret. Verifies tags form a contiguous sequence
   0..N. Queries Aztec nodes to confirm each tag exists on-chain and tag N+1 does NOT exist (proving
   the user disclosed all notes). For each note: recovers the secp256k1 signer from the assertion,
   queries the L1 `EnclaveRegistry` (with BFT consensus) to confirm the signer is a registered
   enclave, verifies the assertion’s content hash matches the note preimage’s `assertionHash`, and
   verifies the assertion has a non-null transcript hash. If L2 tx hashes are provided, queries
   `getTxEffect` to verify the note exists in the transaction and the transcript nullifiers match.
   Verifies Merkle inclusion (unspent) or nullifier inclusion (spent) for each note.
3. **Verifies block header.** Queries multiple Aztec nodes for tree roots at the specified L2 block
   (BFT consensus). Compares `noteHashTreeRoot` and `nullifierTreeRoot` against the request’s
   header.
4. **Verifies input notes.** Confirms each input note’s hash appears in the verified unspent set
   from step 2. Each input’s NoteStateProof is verified: recompute noteHash from preimage, Merkle
   inclusion of uniqueNoteHash, nullifier non-inclusion.
5. **Checks value conservation.** `sum(inputs) == sum(outputs)`.
6. **Computes transcript hash.** `keccak256(inputNullifier_0 || ... || inputNullifier_n)` — commits
   to the exact inputs consumed.
7. **Derives nullifiers.** For each output, `poseidon2(taggingSecret, checkpoint, outputIndex)`.
   This is deterministic per user per epoch — a second transfer in the same epoch produces the same
   nullifiers, which are rejected on-chain.
8. **Signs.** For each output: computes content hash (including transcript hash) and note hash,
   signs with secp256k1 ECDSA (for L1) and Grumpkin Schnorr (for L2), binding the signature to the
   checkpoint, nullifier, and transcript.

The user submits the transaction to the sequencer with the signed assertions attached. The Grumpkin
signature fields are passed as input data for the `AssertionGate` public function via capsules, and
the note assertions are delivered via constrained delivery with tagged private logs.

## 5. L1-to-L2 deposit messaging

### 5.1 Deposit flow

The L1 `TrainingWheelsBridge` integrates with the Aztec rollup’s Inbox contract for proper L1-to-L2
messaging:

1. User calls `depositToAztec(amount, secretHash)` on the bridge.
2. Bridge transfers ERC20 tokens from the user.
3. Bridge computes the content hash:
   `sha256ToField(abi.encodeWithSignature("shield(uint256)", amount))` — amount only, no recipient,
   to preserve L2 privacy.
4. Bridge calls `inbox.sendL2Message({actor: l2Bridge, version}, contentHash, secretHash)`.
5. Bridge emits `Deposit(amount, secretHash, messageKey, leafIndex)`.
6. Returns `(messageKey, leafIndex)` to the caller.

The `secretHash` is `poseidon2(secret, SECRET_HASH_SEPARATOR)` where
`SECRET_HASH_SEPARATOR = 4199652938`. The user reveals `secret` on L2 when consuming the message.

### 5.2 Shield flow (L2)

On L2, `AssertedToken.shield(to, amount, secret, messageLeafIndex)`:

1. Computes the same content hash as L1: `sha256_to_field(selector("shield(uint256)") || amount)`
   where selector = `0x5f0110f9`.
2. Calls `context.consume_l1_to_l2_message(contentHash, secret, portal, messageLeafIndex)` — proves
   the deposit happened on L1.
3. Creates the private note with the enclave’s assertion hash from the capsule.
4. Enqueues the AssertionGate verification for the Grumpkin signature.

Both the L1-to-L2 message consumption and the enclave assertion verification must pass. The message
consumption is the rollup’s own guarantee; the assertion is the training-wheels safety layer.

### 5.3 Bridge state

The bridge stores:

- `rollup` — Aztec Rollup contract address (set at construction). Used to discover the Inbox via
  `rollup.getInbox()` and the version via `rollup.getVersion()`.
- `l2Bridge` — L2 AssertedToken contract address (bytes32). Set via `setL2Bridge()` after L2
  deployment (resolves circular deploy dependency).
- `registry` — L1 EnclaveRegistry for withdrawal signature verification.

## 6. Public nullifier enforcement

### 6.1 The problem

Anyone can run an attested enclave. A user could submit the same state to two enclaves at the same
checkpoint — both would sign, since each is stateless.

### 6.2 Solution

The `AssertionGate` contract enforces one assertion per user per checkpoint epoch via public
execution on L2 — outside the ZK circuits, immune to soundness bugs.

When a transaction arrives with an assertion, the gate:

1. **Verifies the Grumpkin Schnorr signature.** Reconstructs `R = s*G + e*PK`, computes the
   Poseidon2 challenge `e' = poseidon2([R.x, PK.x, PK.y, message, checkpoint, nullifier], sep=0)`,
   and checks `e' == e_lo + e_hi * 2^128`.
2. **Checks** the assertion’s checkpoint epoch is recent: `checkpoint_epoch <= current_epoch` and
   `current_epoch - checkpoint_epoch <= CHECKPOINT_EPOCH_TOLERANCE`. With `EPOCH_SIZE=5` and
   `TOLERANCE=1`, the window is 5-10 L2 slots.
3. **Checks** the nullifier hasn’t been used.
4. **Records** the nullifier.

The nullifier is deterministic: same tagging secret + same checkpoint + same output index = same
nullifier, regardless of which enclave signed it. Two enclaves produce the same nullifier for the
same user’s transaction.

## 7. Enclave properties

**Stateless.** No persistent user data, assertions, or nullifier sets. Each request is
self-contained.

**Untrusted nodes + cross-referencing.** The enclave queries two independent sets of N nodes —
Ethereum L1 RPC endpoints and Aztec L2 node endpoints — and requires a supermajority
(`floor(2N/3) + 1`) to agree for each set. Queries are retried up to 3 times with a 2-second delay
on transient failures. No minority of nodes can feed it false data.

**Open participation.** The binary is open-source with reproducible builds producing a deterministic
PCR0. Anyone can boot an enclave, produce a Nitro attestation, and register their signing key.
Currently registration is admin-gated; trustless on-chain attestation verification is planned.

**Four keypairs** derived from a single master seed via HKDF-SHA256:

| Key               | Curve     | Domain                       | Purpose                                   |
| ----------------- | --------- | ---------------------------- | ----------------------------------------- |
| `signingKey`      | secp256k1 | `nitro-enclave-v1/secp256k1` | ECDSA for L1 bridge verification          |
| `grumpkinKeypair` | Grumpkin  | `nitro-enclave-v1/grumpkin`  | Schnorr for L2 gate verification          |
| `viewingKeypair`  | Grumpkin  | `nitro-enclave-v1/viewing`   | ECDH for note decryption + tag derivation |
| `encryptionKey`   | x25519    | `nitro-enclave-v1/x25519`    | Hybrid encryption for request/response    |

## 8. Node verification

The enclave relies on external node data for every check — deposit existence, tree roots, note
inclusion, nullifier absence, tag existence, enclave registration, and transaction effects. If the
nodes feeding this data are dishonest, the entire system breaks.

### 8.1 Multi-node cross-referencing

The enclave queries two independent sets of nodes:

- **Ethereum L1 endpoints** — for deposit event lookups, block data, and EnclaveRegistry
  `isRegisteredEnclave` checks.
- **Aztec L2 node endpoints** — for block headers (tree roots), latest block numbers, private log
  tag existence, and `getTxEffect` for transaction verification.

For each query, it fans out to all N endpoints in the relevant set and requires `floor(2N/3) + 1` to
agree. If the threshold is not met, the query is retried up to 3 times with a 2-second delay. If
still not met, the enclave throws a `NodeConsensusError` and refuses to sign.

### 8.2 Node selection

The N nodes in each set should be operated by independent infrastructure providers to minimise
correlated failure or collusion. The node endpoints are configured via environment variables
(`NITRO_L1_RPC_ENDPOINTS`, `NITRO_AZTEC_NODE_ENDPOINTS`) and included in the attested PCR0, so users
can verify exactly which providers the enclave uses.

### 8.3 Trust assumption

The enclave trusts that at least `floor(2N/3) + 1` node operators in each set are honest. An
attacker must compromise a supermajority of independent providers simultaneously to feed the enclave
false data. A dishonest minority can be offline or return wrong data without affecting safety.
Liveness degrades only if more than `N - floor(2N/3) - 1` nodes fail simultaneously.

## 9. Enclave communication

### 9.1 Encryption to the enclave

The user must send their request directly to the enclave without exposing it to the operator. At
boot, the enclave derives an x25519 encryption keypair from its master seed — the private key never
leaves the enclave. The public key is embedded in the Nitro attestation document’s user data field,
bound to the PCR0 of the binary.

The attestation user data contains 129 bytes:

```
signingPubkey (33 bytes, compressed secp256k1)
|| encryptionPubkey (32 bytes, x25519)
|| viewingPubkeyX (32 bytes, Grumpkin)
|| viewingPubkeyY (32 bytes, Grumpkin)
```

The per-request flow:

1. User fetches the enclave’s attestation document.
2. User verifies the AWS certificate chain back to the Nitro Attestation PKI root.
3. User checks the PCR0 in the attestation matches the expected hash from the reproducible build.
4. User performs x25519 ECDH with an ephemeral secret against the enclave’s static x25519 public
   key, derives a symmetric key via HKDF-SHA256 (info=`nitro-enclave-v1`), and encrypts the request
   with ChaCha20-Poly1305.
5. Wire format: `ephemeral_x25519_pub (32) || nonce (12) || ciphertext + poly1305_tag`.
6. The encrypted blob is sent to the operator’s proxy over HTTPS.
7. The proxy forwards it over vsock to the enclave. The proxy sees only ciphertext.
8. The enclave decrypts, processes, signs assertions, and returns the encrypted response using the
   same shared secret.

### 9.2 Attestation verification by the user

The attestation document is a COSE_Sign1-signed CBOR structure (in production; JSON placeholder in
development). The user verifies:

- **Certificate chain.** The document’s signature chains to AWS’s Nitro Attestation root CA.
- **PCR0.** The enclave image hash matches the expected value from the open-source reproducible
  build.
- **User data.** The encryption public key, signing public key, and viewing public key are in the
  attested user data field.

## 10. On-chain key registration

### 10.1 Current implementation: admin registration

Both registries are currently admin-gated:

**L2 — AssertionGate:**

- `register_enclave(pub_key_x, pub_key_y)` — admin-only. Stores the key as active, keyed by
  `poseidon2(pub_key_x, pub_key_y, sep=42)`.
- `revoke_enclave(pub_key_x, pub_key_y)` — admin-only. Deactivates the key.

**L1 — EnclaveRegistry:**

- `registerEnclave(address, pcr0)` — owner-only. Stores the enclave’s secp256k1-derived address and
  PCR0 measurement.
- `revokeEnclave(address)` — owner-only. Deactivates the enclave.

## 11. Withdrawal

Withdrawals have a dedicated handler. The user submits a Withdraw request containing the encrypted
note bundle (with assertions and tx hashes), a single input note proof, the withdrawal message
(`userAddress`, `amount`, `destination`, `nonce`), and an optional change output.

The enclave:

1. Performs the same verifications as Transfer (freshness, bundle completeness with full assertion
   verification, block header consensus, input in bundle).
2. Computes `change = input_amount - withdrawal_amount`.
3. Computes transcript hash from the input nullifier.
4. If change > 0, builds a change assertion (same as a transfer output, with transcript). Change
   nullifier: `poseidon2(taggingSecret, checkpoint, 0)`.
5. Builds a withdrawal “virtual” assertion for the gate’s Grumpkin verification. The message is
   `reduceToFr(keccak256(user(20) || amount(32 BE) || destination(20) || nonce(32 BE)))`. Withdrawal
   nullifier: `poseidon2(taggingSecret, checkpoint, 1)`.
6. Signs the withdrawal message with secp256k1 ECDSA for the L1 bridge.

On L2, `AssertedToken.unshield()`:

- Pops the input note, inserts the change note (if any), sends an L2-to-L1 message via
  `sha256_to_field(sender(32) || amount(32) || recipient(32) || nonce(32))`, and enqueues
  `verify_and_decrease_supply()` which calls the gate and decrements total supply.

On L1, `TrainingWheelsBridge.processWithdrawal()`:

- Checks nonce hasn’t been used; marks it used.
- If training wheels enabled: computes
  `keccak256(abi.encodePacked(user, amount, destination, nonce))`, recovers signer via `ecrecover`,
  verifies signer is a registered enclave.
- Transfers ERC20 tokens to destination.

## 12. Privacy

**Per request:** the user provides an encrypted note bundle containing all their notes encrypted for
the enclave’s viewing key. The enclave decrypts these using its Grumpkin viewing keypair via ECDH,
giving it access to the user’s amounts, note hashes, assertion hashes, and spending status. The
enclave also derives the per-user tagging secret which enables it to verify the user’s complete note
set. The enclave has full visibility into the requesting user’s financial history for the duration
of the request.

**After the request:** the enclave wipes working memory. It does not persist the decrypted data.

**What the enclave does not see:** other users’ transactions, notes, or viewing keys. Each request
is isolated to a single user.

**Public nullifier:** `poseidon2(taggingSecret, checkpoint, index)` is opaque. Observers see that
someone transacted at a checkpoint, not who.

## 13. Threat model

**Catches:** value inflation (conservation check fails), phantom notes (no assertion chain to a real
deposit — assertion must be signed by registered enclave), note injection from unrelated
transactions (transcript hash verification + optional L2 tx effect verification), double spends
(bundle completeness + nullifier uniqueness), stale state (block freshness check + epoch tolerance).

**Does not catch:** bugs in the enclave binary itself (mitigated by small auditable codebase +
attested PCR0), AWS compromise (independent failure mode), admin collusion on key registration
(observable), sequencer dropping assertion verification calls (publicly observable).

**Trust statement:** stealing funds requires a soundness bug in Aztec’s circuits AND one of: AWS
attestation compromise, enclave logic bug, or admin/governance compromise on key registration.
Independent failure modes across different systems.

## 14. Removing the training wheels

1. Governance calls `toggleTrainingWheels(false)` on the L1 bridge — withdrawals no longer require
   enclave co-signatures.
2. The `AssertionGate` registration is cleared or the `AssertedToken` is upgraded to skip gate
   calls.
3. Users stop requesting assertions.

## 15. Deterministic nullifier summary

| --- | --- | --- | | Deposit | `reduceToFr(depositTxHash)` | Two enclaves processing the same
deposit produce the same nullifier — only one lands on-chain. | | Transfer output i |
`poseidon2(taggingSecret, checkpoint, i)` | Rate-limits to one transfer per user per epoch.
Deterministic across enclave instances. | | Withdrawal change |
`poseidon2(taggingSecret, checkpoint, 0)` | Same rate-limiting. Index 0 for change. | | Withdrawal
assertion | `poseidon2(taggingSecret, checkpoint, 1)` | Same rate-limiting. Index 1 for the
withdrawal virtual assertion. |

The `taggingSecret` is derived from `poseidon2(ECDH(enclave_viewing_sk, user_pk).x, user_pk.y)`,
making it deterministic per user per enclave viewing key.

## 16. Bundle completeness (sequential tagging)

A critical mechanism not present in the ZK circuits. The enclave must verify the user is disclosing
ALL their notes — otherwise a user could hide notes to double-spend.

Each note emits a “tag” derived from a per-user shared secret:

```
shared_secret  = poseidon2(ECDH(enclave_viewing_sk, user_pk).x, user_pk.y)
tag_i          = poseidon2(shared_secret, i)
siloed_tag_i   = poseidon2([tokenContractAddress, tag_i], sep=2769976252)
```

The siloed tag is emitted as the first field of a private log on Aztec. Tags form a contiguous
sequence 0, 1, 2, … for each user.

The enclave verifies:

1. Decrypts all notes in the bundle using ECDH + ChaCha20-Poly1305.
2. Derives the tagging secret from ECDH between its viewing key and the user’s public key.
3. Checks tags are exactly 0, 1, 2, …, N with no gaps.
4. Queries Aztec nodes to confirm each siloed tag exists on-chain.
5. Queries Aztec nodes to confirm tag N+1 does NOT exist — if it does, the user omitted notes.
6. For each note: recovers the secp256k1 signer from the assertion, queries L1 EnclaveRegistry (BFT
   consensus) to confirm it’s a registered enclave, verifies the content hash matches the note’s
   `assertionHash`, and verifies a non-null transcript hash is present. If the bundle includes L2 tx
   hashes, verifies each note exists in the claimed transaction and the transcript nullifiers match
   the transaction’s nullifiers.
7. Verifies Merkle proofs for each note’s status (unspent: inclusion + nullifier non-inclusion;
   spent: nullifier inclusion).

## 17. Open questions

- **Viewing key exposure.** The enclave’s viewing key gives it decryption access to all notes
  encrypted to it. Whether a more limited key combined with selective note openings could achieve
  the same verification with less exposure is a critical open question.
- **Checkpoint cadence.** The current epoch size of 5 L2 slots determines max transaction rate per
  user. Must balance UX against nullifier set churn.
- **Fees.** Conservation becomes: inputs = outputs + fee.
- **Multi-asset.** Conservation must be per asset type.
- **Trustless registration.** Moving from admin-gated to on-chain attestation verification.
- **Outbox consumption.** The L2-to-L1 withdrawal message is sent via `message_portal` but the L1
  bridge does not yet consume it from the Aztec Outbox with a Merkle proof. Currently it relies
  solely on the enclave secp256k1 signature. Adding Outbox verification would provide rollup-level
  withdrawal guarantees independent of the enclave.
- How is state migrated between rollups.
