# Signature Extraction Risks & Secure Enclave Mitigation

## Abstract

The P256 receipt signature emitted in Obsidion's encrypted private event log is vulnerable to
extraction via a trivial self-transfer attack: a malicious sender transfers to their own second
account and, as the recipient, decrypts the Aztec-layer encryption using standard PXE tooling —
obtaining the plaintext signature without jailbreaking, network interception, or any app
modification. Under a hypothetical ZK soundness failure on Aztec L2, an extracted signature enables
the attacker to craft transactions (via a custom client) that skip note nullification or inflate
change notes while still passing the recipient's `LocalLedgerDb` receipt verification, because the
receipt proves only sender **intent** (who, what amount), not execution **correctness** (value
conservation, proper nullification) — those are orthogonal ZK-proof guarantees. Extending the
receipt to include input-note hashes, nullifiers, or change-note details does not meaningfully help:
under soundness failure the attacker can emit arbitrary nullifiers that satisfy the check, and the
recipient cannot independently verify nullifier derivation without the sender's secret key; the
privacy cost (leaking the sender's balance, note denominations, and spending history) is also
unacceptable. For **direct transfers** (known recipient at send time), the recommended mitigation is
a second encryption layer using the recipient's iOS Secure Enclave P256 key (ECIES: ephemeral ECDH +
AES-256-GCM), applied client-side before the capsule is packed, so the on-chain log carries an
opaque SE-encrypted blob that only the recipient's physical device can decrypt — making signature
extraction impossible even for the attacker who controls the recipient account, at zero additional
Noir gate cost. Key exchange for the recipient's SE public key piggybacks on the existing
note-discovery relay server that Obsidion already plans to operate.

**However, SE encryption is fundamentally incompatible with the paylink system.** Paylinks have no
known recipient at creation time — the whole point is that an arbitrary claimant proves their
identity after the fact (via JWT, zkPassport, or zkTLS). There is no recipient SE public key to
encrypt to. Worse, the paylink creator is the attacker in the threat model: they already hold a
legitimate signing key, they control the escrow creation flow, and they can claim their own paylink
to extract any attestation data. Signing over more specific paylink parameters does not help under
soundness failure because the attacker controls all those parameters. This is an **open problem** —
no proposed mitigation (SE encryption, backend attestation, on-chain nullification) cleanly solves
signature security for paylinks without introducing fundamental trade-offs. The paylink provenance
model may require a different architecture entirely.

Defense-in-depth layers (on-chain receipt nullification, off-chain backend nullification) are
recommended alongside SE encryption for direct transfers.

---

## Table of contents

1. [Threat model recap](#1-threat-model-recap)
2. [Why a leaked signature is dangerous under soundness failure](#2-why-a-leaked-signature-is-dangerous-under-soundness-failure)
3. [Why including note/nullifier hashes in the receipt does not help](#3-why-including-notenullifier-hashes-in-the-receipt-does-not-help)
4. [Why signature extraction is easier than expected: self-transfer](#4-why-signature-extraction-is-easier-than-expected-self-transfer)
5. [Defense-in-depth measures (partial mitigations)](#5-defense-in-depth-measures-partial-mitigations)
6. [Mitigation: Secure Enclave encryption of the receipt log](#6-mitigation-secure-enclave-encryption-of-the-receipt-log)
7. [Alternative mitigations considered](#7-alternative-mitigations-considered)
8. [Paylink incompatibility — open problem](#8-paylink-incompatibility--open-problem)

---

## 1. Threat model recap

### What the receipt system proves

The receipt system proves **provenance**: a transfer was initiated by a registered Obsidion client
holding a valid P256 signing key (bound to Apple App Attest in production). The receipt is a signed
statement of intent:

```
sign(receiptId, noteHashInner, amount, recipientUserId, senderTpkMHash, senderKeyHash)
```

### What the receipt system does NOT prove

The receipt does **not** prove execution correctness — that is the job of Aztec's ZK kernel
circuits. Specifically, the receipt does not prove:

- That the sender's input notes existed with sufficient value
- That those input notes were nullified (spent)
- That the change note has the correct (non-inflated) value
- That the total value was conserved across the transaction

These four properties are enforced by the ZK proof. The receipt and the ZK proof cover **orthogonal,
non-overlapping** guarantees:

| Guarantee                             | Receipt | ZK proof |
| ------------------------------------- | ------- | -------- |
| WHO authorized the transfer           | Yes     | No       |
| WHAT amount they intended to send     | Yes     | No       |
| Input notes are real and nullified    | No      | Yes      |
| Value conservation (inputs = outputs) | No      | Yes      |

### The attacker profile

A malicious user who:

1. Is a registered Obsidion user (has a valid App Attest P256 keypair)
2. Can extract a valid P256 signature from the receipt event log
3. Possesses or discovers a soundness bug in the Aztec L2 ZK system
4. Can build and submit transactions via a custom (non-Obsidion) client

---

## 2. Why a leaked signature is dangerous under soundness failure

### Overview

If an attacker obtains a valid receipt signature and simultaneously has access to a ZK soundness
exploit, they can craft a transaction that **passes both receipt verification and on-chain
inclusion** despite violating value conservation.

### Threat 1: not nullifying "spent" notes (double-spend)

In a normal private transfer, the sender's input notes are nullified (their nullifiers are emitted),
preventing them from being spent again. A soundness exploit could allow the attacker to:

1. Create a new note for the recipient with the correct `noteHashInner`, `amount`, and `receiptId` —
   matching the signed receipt exactly
2. **Not** emit the nullifiers for the sender's input notes, or emit dummy nullifiers that do not
   correspond to any real note

The malicious kernel proof still verifies (soundness is broken), so the transaction is accepted
on-chain. From the recipient's perspective:

- The note exists in the note tree (valid)
- The receipt event decrypts correctly (valid)
- The P256 signature verifies against the receipt payload (valid)
- `LocalLedgerDb` marks the note as authoritative (valid)

But the sender's balance was never decremented. The attacker created tokens from thin air.
Critically, from the recipient's perspective these tokens are indistinguishable from legitimate ones
— the incoming note is structurally valid, spendable on L2, and passes all receipt checks. The
recipient has no way to detect that the backing value was never actually consumed from the sender's
balance.

### Threat 2: inflating the change note

In a normal transfer of 100 tokens from a 500-token input note, the contract creates:

- Recipient note: 100 tokens
- Change note: 400 tokens (returned to sender)

A soundness exploit could allow the attacker to:

1. Create the recipient note with the correct 100 tokens and a valid receipt
2. Create a change note with **500 tokens** (the full input value) instead of 400

The recipient's verification passes because their note and receipt are internally consistent. The
attacker has "spent" 100 tokens according to the receipt but actually retained all 500 — inflating
their balance by 100.

### Why the signature matters

Without the signature, a recipient's `LocalLedgerDb` would flag the note as `unknown` provenance —
the recipient would know they received tokens but could not confirm they came from a registered
Obsidion client. The receipt signature is what makes the note `authoritative`.

If the attacker can **extract** a valid signature and attach it to a malicious transaction, the
recipient has no way to distinguish it from a legitimate transfer. The signature launders the
malicious transaction into an authoritative-looking one.

---

## 3. Why including note/nullifier hashes in the receipt does not help

An intuitive reaction is: "extend the receipt payload to include the sender's input note hashes and
nullifiers, so the recipient can verify accounting."

### What an extended receipt would look like

```
sign(
  receiptId, noteHashInner, amount, recipientUserId, senderTpkMHash, senderKeyHash,
  inputNoteHash1, inputNoteValue1, nullifier1,
  inputNoteHash2, inputNoteValue2, nullifier2,
  changeNoteHash, changeNoteValue
)
```

The recipient would then verify:

- `inputValue1 + inputValue2 == amount + changeValue` (conservation)
- `nullifier1` and `nullifier2` appear in the on-chain nullifier tree
- `changeNoteHash` appears in the note tree

### Why this does not work

#### 3.1 Privacy destruction

Including input note hashes, their values, and their nullifiers in the receipt reveals the sender's
financial state to the recipient:

- **Input note hashes + values**: the recipient learns exactly which notes the sender owned and
  their denominations, revealing balance information and transaction history
- **Nullifiers**: once the recipient knows a nullifier corresponds to a specific note hash, they can
  scan the nullifier tree to determine when (in which block) the note was spent, and cross-reference
  with other public data to deanonymize the sender's activity
- **Change note hash + value**: the recipient learns the sender's remaining balance after the
  transfer

This fundamentally violates Aztec's privacy model. The entire point of note-based UTXO privacy is
that observers (including recipients) cannot link notes to nullifiers or learn sender balances.

#### 3.2 Nullifier verification is circular under soundness failure

Even if the recipient checks that the claimed nullifiers exist in the nullifier tree, this check is
meaningless under a soundness exploit:

- The attacker can emit **any** nullifier they want. Nullifiers are just `Field` elements pushed
  onto the kernel's accumulated data. With a soundness bug, the kernel proof verifies regardless of
  whether the nullifier was correctly derived from a real note.
- The recipient cannot independently verify that a nullifier was correctly computed from a specific
  note, because that computation requires the sender's **nullifier secret key** (`nsk_app`). The
  recipient does not have (and must not have) this key.
- So the attacker would include fake nullifiers in the receipt, emit those same fake nullifiers in
  the malicious transaction (possible because soundness is broken), and the recipient's check would
  pass.

The verification is circular: the receipt says "these nullifiers should exist," the attacker makes
them exist on-chain (via the soundness bug), and the recipient confirms they exist. No actual
accounting was verified.

#### 3.3 Partial help at best

There is one scenario where extended receipts provide marginal value: if the soundness bug allows
creating notes but **not** emitting arbitrary nullifiers. In this narrow case, the attacker could
not make the receipt's claimed nullifiers appear on-chain, and the recipient's check would fail.

But this is an extremely specific failure mode. Most soundness bugs that allow note creation without
proper input consumption would also allow arbitrary nullifier emission, since both are side effects
accumulated by the same kernel circuit.

#### 3.4 Note selection fragility

A practical issue: the PXE selects which notes to spend during simulation. If the sender signs a
receipt binding it to specific input notes, but note selection changes between signing and proving
(e.g., due to concurrent transactions or note discovery), the receipt becomes invalid. This creates
a tight coupling between the signing step and the PXE's internal note selection logic, making the
flow fragile and error-prone.

#### 3.5 Summary

| Extended receipt check                | Effective under soundness failure? | Privacy cost                     |
| ------------------------------------- | ---------------------------------- | -------------------------------- |
| Conservation: inputs = outputs        | No (attacker controls values)      | Total (reveals balance)          |
| Nullifiers exist in tree              | No (attacker emits fake ones)      | High (links notes to nullifiers) |
| Nullifier correctly derived from note | Cannot verify (needs sender's nsk) | N/A                              |
| Change note value is correct          | No (attacker controls change note) | High (reveals remaining balance) |

**Conclusion**: extending the receipt with note/nullifier data does not meaningfully protect against
soundness exploits, and the privacy cost is unacceptable.

---

## 4. Why signature extraction is easier than expected: self-transfer

### The extraction-free assumption

The initial security model assumed that extracting the P256 signature from the Obsidion iOS app
would be extremely difficult due to:

- Apple Secure Enclave protecting the signing key
- No jailbreak, no developer mode
- Runtime memory inspection being blocked on non-jailbroken iOS
- No network path exposing the plaintext (capsule stays PXE-local; on-chain logs are encrypted to
  the recipient)

### The self-transfer attack

This assumption overlooks a fundamental property of the receipt system: **the recipient is designed
to decrypt the receipt event.** If the attacker controls the recipient, extraction is trivial.

#### Attack flow

1. The attacker owns two Aztec accounts: **A** (sender) and **B** (recipient)
2. Using the legitimate Obsidion app, the attacker initiates a transfer from A to B. The contract
   enforces `from != to`, but A and B are different addresses — the check passes.
3. The Obsidion app creates a valid P256 signature, encodes it into the capsule, and submits the
   transaction. The transfer executes normally.
4. The receipt event is encrypted to B's Aztec Grumpkin public key via
   `self.emit(receipt_event).deliver_to(to, MessageDelivery::UNCONSTRAINED_ONCHAIN)`
5. The attacker runs **any** Aztec-compatible client (not necessarily Obsidion) with B's keys, calls
   `pxe.getPrivateEvents()`, and decrypts the log. Standard Aztec functionality — no special access
   required.
6. The decrypted `ReceiptEvent` contains all 10 fields, including the full P256 public key and ECDSA
   signature in fields `[5..9]`.

```
Decrypted ReceiptEvent:
  [0]  receiptId           ← attacker knows
  [1]  noteHashInner       ← attacker knows
  [2]  amount              ← attacker knows
  [3]  recipientUserId     ← attacker knows
  [4]  senderTpkMHash      ← attacker knows
  [5-9] crypto_a..e        ← P256 pubkey + ECDSA signature IN PLAINTEXT
```

The attacker now holds a valid signature over a known receipt payload.

#### Why network/PXE interception doesn't matter

The self-transfer attack is strictly more powerful than any network-level attack:

| Attack vector                    | Extracts signature?                             | Requires special access?      |
| -------------------------------- | ----------------------------------------------- | ----------------------------- |
| Sniff PXE → node traffic         | No (only encrypted ciphertext in `Tx`)          | N/A                           |
| Modified node captures `Tx`      | No (`Tx` has no capsule, only encrypted logs)   | N/A                           |
| Decrypt captured log as sender   | No (encrypted to recipient's key, not sender's) | N/A                           |
| App runtime memory extraction    | Possible but hard (iOS hardening)               | Jailbreak or equivalent       |
| **Self-transfer to own account** | **Yes (trivially)**                             | **None — standard app usage** |

The self-transfer requires:

- No jailbreaking
- No custom node
- No developer mode
- No app bugs
- No network interception

It uses the Obsidion app exactly as designed. The only "attack" is that the recipient happens to be
the same person as the sender.

#### Why the existing transfer-to-self check doesn't help

The contract has `assert(!from.eq(to), "no self-send")`, but this only prevents sending to the
**same address**. The attacker uses two different addresses (A and B), both under their control.
There is no on-chain mechanism to detect that two different Aztec addresses belong to the same
physical person.

#### What the attacker does with the extracted signature

The legitimate transfer (A → B) has already been mined. The attacker's balance moved from A to B —
no money was lost. But now the attacker has:

- A valid P256 signature from a registered Obsidion device
- The full receipt payload it was signed over
- The specific `receiptId`, `noteHashInner`, and `amount` values

If the attacker later discovers a soundness bug, they can craft a malicious transaction (via a
custom client) that:

1. Creates a recipient note with the **same** `noteHashInner`, `amount`, and `receiptId` as the
   extracted receipt
2. Exploits the soundness bug to skip proper nullification or inflate the change note
3. Emits the receipt event containing the extracted signature

The victim recipient's `LocalLedgerDb` verifies the signature, matches all fields, and marks the
note as authoritative. The attack succeeds.

---

## 5. Defense-in-depth measures (partial mitigations)

The following measures do not fully resolve the signature extraction problem, but they raise the bar
for exploitation and could be worth implementing alongside the primary SE encryption mitigation.

### 5.1 On-chain nullification of receipt IDs

**Mechanism:** During `transfer_private_to_private`, the contract emits an additional nullifier
derived from the `receiptId`:

```noir
// In transfer_private_to_private, after emitting the receipt event:
let receipt_nullifier = poseidon2_hash([RECEIPT_NULLIFIER_DOMAIN_SEP, receipt_id]);
self.context.push_nullifier(receipt_nullifier);
```

Any future transaction that attempts to emit the same `receipt_nullifier` will be rejected by the
protocol (duplicate nullifier), preventing the same `receiptId` and its associated signature from
being reused in a second transaction.

**What it stops:** A naive attacker who extracts a signature via self-transfer and then tries to
submit a second transaction reusing the exact same `receiptId` + signature pair. Since the
legitimate transfer already emitted the receipt nullifier, the malicious transaction fails at the
protocol level.

**What it does NOT stop:** The attacker can work around this by structuring the attack differently,
in a way that obtains unnullified receipts somehow, e.g. extracting a signature via
non-self-transfer way, although there seems to be no easy way to do this.

**However**, this defense collapses if the attacker's soundness exploit also allows bypassing
nullifier checks — which is likely, since note nullification and receipt nullification both go
through the same kernel circuit and nullifier tree. If the attacker can skip note nullification
(threat 1), they may also be able to skip receipt nullification too.

**Verdict:** Implement as a **free bonus** — it costs one extra `push_nullifier` call (~negligible
gate overhead) and blocks the simplest replay vector. But it lives in the same ZK trust domain as
the thing it's protecting against, so it provides no defense against a soundness-level attacker.

### 5.2 Off-chain nullification via backend

**Mechanism:** The Obsidion backend maintains a database of consumed receipt IDs. When the
**sender's** Obsidion app submits a transfer, it reports the `receiptId` to the backend
(authenticated via App Attest). The backend marks it as used. If the same `receiptId` appears in a
second transaction, the recipient's verification (which queries the backend) rejects it.

**Key difference from on-chain nullification:** This operates entirely outside the Aztec ZK system.
A soundness exploit cannot bypass a server-side database check. The security guarantee comes from
the backend's App Attest authentication, not from the ZK proof.

**What it stops:** Receipt replay even under full soundness failure, **provided** the legitimate
transfer's `receiptId` was reported to the backend before the attacker attempts to reuse it.

**Limitations:**

- **Report suppression via self-MITM:** The attacker performs the self-transfer using the Obsidion
  app, which would normally report the `receiptId` to the backend. If the report goes through, the
  `receiptId` is marked as used and the defense holds.

  However, the attacker can suppress the report by intercepting their own app's HTTPS traffic to
  the backend (e.g., installing a custom CA certificate on iOS — no jailbreak needed — and using a
  proxy like mitmproxy to drop the specific request). The receipt is never marked as used.

  Mitigation: the backend could cross-reference reported receipts with on-chain events (the backend
  can scan for receipt nullifiers or note hashes), but this adds complexity. Certificate pinning in
  the app would also make the self-MITM significantly harder.

- **Centralization:** The backend is a single point of failure and trust. If it's down, receipts
  can't be validated. If it's compromised, the used-receipt database can be manipulated.

- **Liveness dependency:** Every transfer requires a backend round-trip at send time (to report the
  receipt). Offline transfers are impossible.

**Verdict:** Stronger than on-chain nullification because it's outside the ZK trust domain. Worth
implementing as a **secondary defense layer** alongside SE encryption. The MITM-your-own-app concern
can be mitigated with certificate pinning.

### 5.3 Commitment on-chain, signature off-chain via backend

**Mechanism:** The on-chain receipt event contains only
`commitment = poseidon2Hash(senderPubKey || signature)` instead of the actual crypto fields. The
full signature is stored on the Obsidion backend at send time and released only to App
Attest-authenticated clients.

**What it stops:** The self-transfer attack entirely. The custom client decrypts the Aztec layer and
gets only an opaque hash — the signature never touches the chain. The backend refuses to release the
signature to non-Obsidion clients.

**Limitations:**

- Backend liveness is required for receipt verification (not just sending)
- Backend stores all signatures (operational and privacy concentration)
- If the backend is compromised, all stored signatures leak

**Verdict:** The strongest **non-hardware** alternative. If SE key exchange proves too complex to
implement in the near term, this approach provides equivalent extraction resistance using only
server-side infrastructure. Can be combined with on-chain nullification for defense-in-depth.

### 5.4 Summary of partial mitigations

| Measure                     | Blocks naive replay?  | Blocks soundness-level attacker? | Outside ZK trust domain? | Standalone sufficient? |
| --------------------------- | --------------------- | -------------------------------- | ------------------------ | ---------------------- |
| On-chain receipt nullifier  | Yes                   | No (same kernel circuits)        | No                       | No                     |
| Off-chain backend nullifier | Yes                   | Yes (server-side check)          | Yes                      | Mostly (MITM concern)  |
| Commitment + backend        | Yes (no sig on-chain) | Yes                              | Yes                      | Yes (liveness dep)     |

**Recommended layering:**

1. On-chain receipt nullifier — free, always-on
2. Off-chain backend nullifier — defense-in-depth, blocks soundness-level replay
3. SE encryption (Section 6) — primary defense, hardware-rooted, blocks extraction entirely

---

## 6. Mitigation: Secure Enclave encryption of the receipt log (primary)

### Core idea

The root problem is that any Aztec client with the recipient's viewing keys can decrypt the receipt
event. The mitigation adds a **second encryption layer** using the recipient's Secure Enclave P256
key, so that only the recipient's physical iOS device (running the Obsidion app) can decrypt the
signature.

### Key exchange: leveraging the existing note-discovery server

Obsidion already plans to run a **note-discovery relay server** that solves a related problem: in
Aztec, a recipient must register the sender's address in their PXE before they can discover incoming
notes. Rather than requiring users to manually add contacts, the Obsidion client periodically
queries this server to learn which senders have sent notes to them, and silently registers those
addresses in the background.

The same server can provide the **reverse direction** for SE key exchange:

1. **Registration (recipient side):** When the recipient's Obsidion app provisions its Secure
   Enclave encryption key, it uploads the SE public key to the discovery server, keyed by the
   recipient's Aztec address (and/or `userId`).

2. **Lookup (sender side):** Before constructing a transfer, the sender's app queries the discovery
   server:

   ```
   GET /keys/{recipientAddress}
   → { seEncryptionPubKey: Buffer, userId: Fr }
   ```

   The sender already knows the recipient's address (they entered it to initiate the transfer), so
   no new information is required. The server returns both the SE encryption public key and the
   recipient's `userId` (needed for the receipt's `recipientUserId` field).

3. **Mapping:** The server maintains a simple mapping:
   ```
   aztecAddress → { seEncryptionPubKey, userId }
   ```
   This mapping is populated during Obsidion onboarding and updated on device changes (key
   rotation).

This approach requires no separate key-exchange infrastructure — it piggybacks on a server that
already needs to exist for note discovery. The server is a liveness dependency (transfers fail if
it's unreachable), but not a security dependency (it cannot forge SE keys; a compromised server that
returns a wrong key would cause decryption failure, not signature leakage).

### Cryptographic primitive: ECIES over P256

The iOS Secure Enclave supports ECDH key agreement via `SecKeyCreateSharedSecret` with the
`ecdhKeyExchangeStandard` algorithm. This enables standard ECIES (Elliptic Curve Integrated
Encryption Scheme):

**Encryption (sender side, in software — no SE needed):**

```
1. Generate ephemeral P256 keypair: (ephPriv, ephPub)
2. sharedSecret = ECDH(ephPriv, recipientSEPub)    // standard P256 scalar mul
3. aesKey       = HKDF(sharedSecret, "obsidion-receipt-v1")
4. (ciphertext, tag) = AES-256-GCM(aesKey, nonce, plaintext)
5. Output: (ephPub, nonce, ciphertext || tag)
```

**Decryption (recipient side, requires Secure Enclave):**

```
1. sharedSecret = SecKeyCreateSharedSecret(sePrivKeyRef, ephPub)
   // ECDH happens INSIDE the Secure Enclave
   // The SE private key NEVER leaves the hardware
   // The shared secret is returned to app memory
2. aesKey    = HKDF(sharedSecret, "obsidion-receipt-v1")
3. plaintext = AES-256-GCM-Decrypt(aesKey, nonce, ciphertext, tag)
4. Zero sharedSecret and aesKey from memory
```

### What gets SE-encrypted

Only the provenance-proving fields (P256 public key + ECDSA signature) are SE-encrypted. The receipt
metadata stays in the clear because the recipient already learns it from the note itself:

```
Current event layout (10 fields):
  [0]    receiptId            ← cleartext
  [1]    noteHashInner        ← cleartext
  [2]    amount               ← cleartext
  [3]    recipientUserId      ← cleartext
  [4]    senderTpkMHash       ← cleartext
  [5-9]  crypto_a..e          ← pubkey (64B) + sig (65B), packed at 31B/field

New event layout with SE encryption (~14 fields):
  [0]    receiptId            ← cleartext (same)
  [1]    noteHashInner        ← cleartext (same)
  [2]    amount               ← cleartext (same)
  [3]    recipientUserId      ← cleartext (same)
  [4]    senderTpkMHash       ← cleartext (same)
  [5-6]  ephemeralPubKey      ← 33 bytes compressed P256 → 2 fields
  [7]    nonce                ← 12 bytes → 1 field
  [8-13] sealedCrypto         ← AES-GCM(pubkey ‖ sig) = 129B ct + 16B tag = 145B → 5 fields
```

The event grows from 10 to ~14 fields. This is within the Aztec `MAX_EVENT_SERIALIZED_LEN` of 12
fields for the content portion (the total `MESSAGE_PLAINTEXT_LEN` of 14 fields provides room for the
metadata and randomness fields added by the protocol).

> **Note**: if the 14-field layout exceeds the current Aztec event size limits, the metadata fields
> (receiptId, amount, etc.) can be hashed into a single commitment field, with the full metadata
> delivered via the off-chain channel used for key exchange. This reduces the event to ~10 fields
> while preserving on-chain integrity.

### Double encryption architecture

The receipt event passes through two encryption layers:

```
Receipt plaintext
  → SE ECIES encrypt (signature fields only, to recipient's SE P256 key)
  → Pack into capsule as Fr[] fields
  → Noir contract loads capsule, builds ReceiptEvent, emits it
  → Aztec deliver_to encrypts entire event to recipient's Grumpkin key
  → On-chain: double-encrypted log

On-chain log structure:
  Aztec-AES128(                           ← outer layer (recipient's Grumpkin key)
    ReceiptEvent(
      receiptId, noteHashInner, amount,   ← cleartext metadata (after Aztec decrypt)
      SE-ECIES(pubkey ‖ signature)        ← inner layer (recipient's SE P256 key)
    )
  )
```

### End-to-end flow

#### Step 1: Sender's TypeScript (before tx creation)

```typescript
// recipientSEPub: resolved via key exchange (assumed solved)
// senderPubKey: 64 bytes, ecdsaSig: 65 bytes (from signReceipt)

const eph = generateP256KeyPair()
const shared = p256ECDH(eph.privateKey, recipientSEPub)
const aesKey = hkdf(shared, "obsidion-receipt-v1")
const nonce = randomBytes(12)

const plainCrypto = Buffer.concat([senderPubKey, ecdsaSig]) // 129 bytes
const { ciphertext, tag } = aesGcmEncrypt(aesKey, nonce, plainCrypto)

const capsuleData = encodeReceiptForCapsule({
  receiptId,
  noteHashInner,
  amount,
  recipientUserId,
  senderTpkMHash,
  ephPubCompressed: eph.publicKeyCompressed, // 33 bytes
  nonce, // 12 bytes
  sealedCrypto: Buffer.concat([ciphertext, tag]), // 145 bytes
})
```

#### Step 2: Noir contract (essentially unchanged)

The contract is agnostic to the content of the crypto fields. It loads the capsule and emits the
event. The only change is the array size:

```noir
let receipt_data: [Field; 14] = unsafe {
    let opt: Option<[Field; 14]> = capsules::load(self.address, receipt_id);
    assert(opt.is_some(), "missing receipt capsule");
    opt.unwrap()
};

let receipt_event = ReceiptEvent {
    receipt_id:         receipt_data[0],
    note_hash_inner:    receipt_data[1],
    amount:             receipt_data[2],
    recipient_user_id:  receipt_data[3],
    sender_tpk_m_hash:  receipt_data[4],
    // SE-encrypted crypto fields (opaque to the contract)
    crypto_a: receipt_data[5],
    crypto_b: receipt_data[6],
    // ... through crypto_i
};

self.emit(receipt_event).deliver_to(to, MessageDelivery::UNCONSTRAINED_ONCHAIN);
```

**Zero additional gate cost.** The SE encryption/decryption happens entirely in TypeScript. The Noir
contract just moves opaque fields.

#### Step 3: Aztec encryption (automatic)

`deliver_to` wraps the entire event in AES128 encryption to the recipient's Grumpkin key. This is
the outer layer and operates identically to the current implementation.

#### Step 4: Recipient's Obsidion app (verification)

```typescript
// 4a: Strip Aztec layer (standard PXE)
const event = await dataSource.getReceiptEvent(receiptId)
// → receiptId, noteHashInner, amount, recipientUserId, senderTpkMHash,
//   ephPubCompressed, nonce, sealedCrypto

// 4b: Strip SE layer (requires Secure Enclave hardware)
const ephPub = decompressP256(event.ephPubCompressed)
const shared = await SecureEnclave.keyAgreement(
  myKeyRef, // SecKeyRef — handle to SE private key, never exported
  ephPub,
)
const aesKey = hkdf(shared, "obsidion-receipt-v1")
const plainCrypto = aesGcmDecrypt(aesKey, event.nonce, event.sealedCrypto)
// immediately wipe shared, aesKey from memory

// 4c: Extract and verify
const senderPubKey = plainCrypto.subarray(0, 64)
const ecdsaSig = plainCrypto.subarray(64, 129)

const payload = buildReceiptPayload({
  receiptId: event.receiptId,
  noteHashInner: event.noteHashInner,
  amount: event.amount,
  recipientUserId: event.recipientUserId,
  senderTpkMHash: event.senderTpkMHash,
})
verifyEcdsaP256(payload, ecdsaSig, senderPubKey)
```

#### Step 5: Custom client attack (BLOCKED)

```
Strip Aztec layer     → succeeds (has recipient's Aztec Grumpkin keys)
  Gets: receiptId, noteHashInner, amount, recipientUserId, senderTpkMHash
  Gets: ephPubCompressed, nonce, sealedCrypto (opaque encrypted blob)

Strip SE layer        → BLOCKED
  SecKeyCreateSharedSecret requires the SE private key reference.
  The SE private key:
    - lives in the Secure Enclave hardware
    - no API to export it (not even to the OS kernel)
    - bound to the specific physical device
    - not included in iCloud backups
    - not included in iTunes/Finder backups
    - not accessible without the Obsidion app binary
    - hardware-fused to the silicon; cannot be cloned
```

The custom client gets the receipt metadata (which it could derive from the note anyway) but
**cannot extract the P256 public key or signature.**

### Self-transfer attack with SE encryption

Revisiting the self-transfer scenario:

1. Attacker sends from account A to account B (both theirs) using Obsidion
2. Attacker runs a custom client with B's Aztec keys
3. Custom client decrypts the Aztec layer → gets the SE-encrypted blob
4. Custom client **cannot** decrypt the SE layer → no signature extracted

Even if the attacker uses the Obsidion app as B's client to receive the transfer, the Obsidion app
would decrypt the signature internally for verification but would **not expose it** to any external
interface. The decrypted signature exists only briefly in the app's memory during verification,
protected by iOS runtime security.

### Security properties

| Property                                      | Current design             | With SE encryption         |
| --------------------------------------------- | -------------------------- | -------------------------- |
| Signature confidentiality vs node             | Yes (capsule is PXE-local) | Yes (same)                 |
| Signature confidentiality vs custom recipient | **No**                     | **Yes**                    |
| Self-transfer extraction                      | **Trivially possible**     | **Blocked by SE hardware** |
| Defense independent of ZK soundness           | No                         | **Yes (hardware-rooted)**  |
| Additional gate cost in Noir                  | N/A                        | **Zero**                   |

### Practical considerations

#### iOS API availability

`SecKeyCreateSharedSecret` with `kSecKeyAlgorithmECDHKeyExchangeStandard` is available on iOS 10+
and works with Secure Enclave-backed keys. This is a mature, well-tested API.

#### The shared secret does leave the SE

`SecKeyCreateSharedSecret` returns the ECDH shared secret to the app's user-space memory. The SE
private key never leaves hardware, but the derived shared secret (and subsequently the AES key)
exist briefly in app memory. This is inherent to all ECDH-based schemes. Mitigations:

- The shared secret and AES key are ephemeral — zero them immediately after decryption
- Each receipt uses a different ephemeral key, so compromising one shared secret reveals only one
  receipt
- Extracting the shared secret requires runtime memory instrumentation of a non-jailbroken iOS app,
  which remains extremely difficult

#### Device loss and recovery

The SE key is irrecoverable if the device is lost or destroyed:

- **Recommended**: persist verified (decrypted) receipt data in the app's local encrypted database
  after first verification. The SE is only needed for initial decryption, not for re-reading old
  receipts.
- **Key rotation**: when the recipient sets up a new device, they register a new SE key. Old
  unverified receipts (not yet decrypted before the device switch) become unverifiable — an
  acceptable edge case for most users.

#### Multiple devices

Each iOS device has a unique SE key. If the recipient has multiple devices (iPhone + iPad), the
sender would need to know which key to encrypt to. Options:

- Register multiple SE public keys per user in the key registry
- Designate a "primary device" for receipt verification
- Encrypt to all registered keys (increases event size proportionally)

#### Sender does not need a Secure Enclave

The sender generates an **ephemeral** P256 keypair in software and performs standard P256 ECDH with
the recipient's SE public key. No hardware requirement on the sender side — only the recipient needs
the Secure Enclave for decryption.

---

## 7. Alternative mitigations considered

These approaches were evaluated as potential replacements for SE encryption. They are documented
here for completeness; several are also referenced in Section 5 as defense-in-depth layers.

### 7.1 Symmetric MAC instead of public-key signature

**Approach**: replace the P256 signature with an HMAC using a shared secret established during App
Attest enrollment between the sender's device and the Obsidion backend. The MAC is included in the
event but is useless without the shared secret.

**Verdict**: eliminates extractable cryptographic artifacts entirely — the MAC is a symmetric
primitive, worthless without the shared secret, and the attacker cannot forge a new MAC for a
different receipt. However, verification always requires the backend (no offline verification
possible), and the enrollment flow changes significantly (must establish per-user HMAC secrets).

### 7.2 Split signature (2-of-2 shares)

**Approach**: split the ECDSA signature into two XOR shares: `share_A XOR share_B = signature`.
`share_A` goes on-chain in the encrypted event; `share_B` goes to the Obsidion backend. Neither
share alone reveals anything about the signature (information-theoretic security).

**Verdict**: requires both the backend AND the on-chain decryption to be compromised simultaneously.
Stronger than pure backend storage because even a fully compromised backend only yields `share_B`,
which is indistinguishable from random without `share_A`. Main trade-off is the same liveness
dependency for verification.

### 7.3 ZK proof of provenance (instead of signature)

**Approach**: instead of including a signature in the event, the sender produces a ZK proof that
they know a P256 signing key registered with the Obsidion backend, and that this key signed the
receipt payload. The proof is verified by the contract; no signature appears anywhere.

**Verdict**: elegant in theory, but P256 signature verification in Noir is already expensive (~83k
gates). A proof-within-a-proof would be even more costly. And critically, if the attacker exploits
ZK soundness bugs, they can forge the provenance proof too — it lives in the same trust domain as
the thing it's protecting against.

### Comparison matrix

| Mitigation              | Blocks self-transfer?          | Independent of ZK soundness? | Complexity      | Centralization |
| ----------------------- | ------------------------------ | ---------------------------- | --------------- | -------------- |
| On-chain nullification  | No (bypassed by soundness bug) | No (same trust domain)       | Low             | None           |
| Off-chain nullification | Yes (server-side)              | Yes                          | Medium          | Medium         |
| Commitment + backend    | Yes (sig off-chain)            | Yes                          | Medium          | Medium         |
| Symmetric MAC           | Yes (no extractable artifact)  | Yes                          | Medium          | High           |
| Split signature         | Yes (needs both shares)        | Yes                          | Medium          | Medium         |
| ZK provenance proof     | No (same trust domain)         | No                           | High            | None           |
| **SE encryption**       | **Yes**                        | **Yes**                      | **Medium-High** | **Low**        |

SE encryption is the only mitigation that is simultaneously:

- Hardware-rooted (security does not depend on any server)
- Independent of the ZK trust domain
- Decentralized (no backend needed for core security, only for key lookup)

Its primary cost is key exchange complexity, which is addressed in Section 6 via the existing
note-discovery server infrastructure.

---

## 8. Paylink incompatibility — open problem

> **Status**: unresolved. This section documents a fundamental gap in the security model. None of
> the mitigations described in Sections 5–7 cleanly extend to the paylink system. The paylink
> provenance model may require a different architecture entirely.

### 8.1 Why SE encryption does not apply to paylinks

The SE encryption mitigation (Section 6) has a hard prerequisite: **a known recipient at send
time** whose SE public key the sender can encrypt to. Paylinks violate this by design.

In the paylink flow (see `PAYLINK_FLAVORS.md`), the sender creates an escrow contract and publishes
a shareable link. The recipient is unknown until claim time — that is the entire point of the
product. The recipient proves their identity (email via JWT, name via zkPassport, Twitter handle via
zkTLS) to claim. There is no Aztec address, no `userId`, and no SE public key available when the
paylink is created.

SE encryption requires:

1. Sender looks up recipient's SE public key → **impossible** (no recipient yet)
2. Sender encrypts signature fields to that key → **impossible**
3. Only recipient's physical device can decrypt → **not applicable**

This is not a timing issue or an implementation gap — it is a structural incompatibility between SE
encryption and the open-recipient design of paylinks.

### 8.2 The attacker IS the paylink creator

For direct transfers, the threat model is: attacker (sender) extracts a signature to later forge
authoritative notes targeting a victim (recipient). The receipt system provides an orthogonal check
— WHO authorized — and SE encryption protects the signature from extraction.

For paylinks, the threat model collapses. The attacker is the paylink creator. They:

- Already hold a legitimate App Attest signing key (they are a registered Obsidion user)
- Control the escrow creation flow (they choose amount, commitment, all parameters)
- Can sign any receipt/attestation the app asks them to sign — it is their own device
- Can claim their own paylink to extract any attestation data from the claim flow

Under soundness failure, the attack is:

1. Attacker creates a paylink using the Obsidion app. The app signs an attestation.
2. The soundness bug allows the escrow contract to be created without actually locking tokens
   (no nullification of input notes) or with an inflated change note.
3. The attestation is genuine — it came from a real Obsidion client.
4. A victim claims the paylink. Their `LocalLedgerDb` (if extended to cover paylinks) would
   see a valid attestation and mark the claimed tokens as authoritative.
5. The victim received fabricated tokens that pass all provenance checks.

The attacker did not need to extract a signature from anyone else. They used their own legitimate
signing key to attest to a transaction that was malicious at the ZK level. The receipt proves "a
registered Obsidion client created this paylink" — which is true, but irrelevant, because the
attacker *is* a registered client.

### 8.3 Self-claim extraction makes it worse

Even if the paylink attestation were somehow protected (e.g., encrypted to a backend key), the
attacker can claim their own paylink to observe the full claim flow:

- For `email` flavor: create paylink to their own email, claim with their own JWT
- For `zkp_name` flavor: create paylink to their own name, claim with their own zkPassport proof
- For `twitter` flavor: create paylink to their own handle, claim with their own zkTLS attestation

The claim process must deliver enough data for the claimant to verify and spend the tokens. If any
attestation or signature is part of that data, the attacker-as-claimant obtains it.

For the Twitter flavor specifically, the paylink URL may be posted publicly, which further widens
the exposure surface — though the self-claim attack already makes this moot.

### 8.4 Signing over more specific data does not help

An intuitive reaction: "make the paylink attestation sign over more specific data — the commitment
hash, the escrow contract address, the flavor type." This does not help under soundness failure for
the same reason extended receipts don't help for direct transfers (Section 3): the attacker controls
all the signed parameters. They create the paylink, they choose the commitment, they choose the
amount. The attestation is internally consistent with the malicious transaction because the attacker
constructed both.

### 8.5 Comparison of transfer types

| Property | Direct transfer | Paylink |
|---|---|---|
| Recipient known at send time | Yes | No |
| SE encryption applicable | Yes | **No** |
| Attacker must extract signature | Yes (self-transfer) | **No** (attacker is creator) |
| Receipt proves something useful | WHO authorized | Only that creator used Obsidion app |
| Backend attestation viable | Yes (sender reports) | Partially (see below) |

### 8.6 Directions considered (none fully satisfactory)

**Backend attestation of paylink creation**: The Obsidion backend could independently verify the
paylink creation transaction (check that the escrow was properly funded, value conservation holds in
the tx effects) and sign its own attestation. The claimant's app would check the backend attestation
before marking claimed tokens as authoritative. This is outside the ZK trust domain — a soundness
bug cannot forge the backend's signature. However: the backend is verifying the tx effects produced
by the same ZK system that might have a soundness bug, so its verification is only as good as the
proof it is checking. The backend would need to re-execute or independently verify the transaction,
not just trust the on-chain proof — which is a significant engineering and trust challenge.
Additionally, the attacker could self-MITM to suppress the backend report (same limitation as
Section 5.2).

**Lower trust tier for paylink-received funds**: Accept that paylinks have a weaker security model.
Paylink-claimed tokens count toward `uxSpendable` but not `authoritativeSpendable` (or at a lower
tier). This is honest but reduces the utility of paylinks for any flow that requires authoritative
balance (withdrawal, migration).

**Amount caps and rate limits**: Limit paylink value to reduce blast radius. Does not solve the
problem but contains damage. Practical as a compensating control.

**None of these are satisfactory as a primary defense.** The fundamental issue is that in the
paylink flow, the attacker and the attestor are the same entity. Any attestation the app produces is
a genuine attestation of a potentially malicious transaction. This may require rethinking the
provenance model for paylinks at a more fundamental level.
