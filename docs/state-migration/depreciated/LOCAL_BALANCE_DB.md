# Local Balance DB (App Attest–Gated): spec sketch

> **Scope**: define the on-device local ledger (“local balance DB”) and the signed/verified payloads
> (App Attest assertions + transfer receipts) so that:
>
> - `migrate()` can safely re-issue balances “as-of snapshot `S`”, and
> - the L1 portal can safely release USDC on withdrawals via **direct signature verification on L1**
>   (without parsing Apple certificate chains per withdrawal).

---

## Table of contents

- [1. Goals and non-goals](#1-goals-and-non-goals)
  - [1.1 Goals](#11-goals)
  - [1.2 Non-goals (for this first pass)](#12-non-goals-for-this-first-pass)
- [2. Key assumptions (from `TOKEN_MIIGRATION.md`)](#2-key-assumptions-from-token_miigrationmd)
- [3. Security invariants (what must always hold)](#3-security-invariants-what-must-always-hold)
- [4. Identity, keys, and enrollment (placeholder)](#4-identity-keys-and-enrollment-placeholder)
  - [4.1 Terminology](#41-terminology)
  - [4.2 Enrollment requirement](#42-enrollment-requirement)
- [5. Ledger model (what the DB stores)](#5-ledger-model-what-the-db-stores)
  - [5.0 Incoming transfer credit rule](#50-incoming-transfer-credit-rule-decision-before-schema)
  - [5.0.1 Linking receipt log ↔ note (`receipt_id`)](#501-linking-receipt-log--note-receipt_id)
  - [5.0.2 Receipt log plaintext + membership check (v0)](#502-receipt-log-plaintext--membership-check-v0)
  - [5.1 Core entities (suggested)](#51-core-entities-suggested)
  - [5.2 Derived balances](#52-derived-balances)
  - [5.3 Finality tagging and checkpoint resolution (Alpha concrete path)](#53-finality-tagging-and-checkpoint-resolution-alpha-concrete-path)
- [6. Signed messages (App Attest + transfer receipts)](#6-signed-messages-app-attest--transfer-receipts)
  - [6.1 Canonical hash input](#61-canonical-hash-input)
- [7. Remaining open questions](#7-remaining-open-questions-after-locking-v0-transfer-receipts)
- [8. Next steps](#8-next-steps)

## 1. Goals and non-goals

### 1.1 Goals

- define a local data model that produces:
  - **l2-final-balance** (L2-mined view; spendable for UX), and
  - **l1-final-balance** (L1-final view; used for withdrawals + migration “as-of `S`”)
- define canonical **signed messages** derived from local ledger state for:
  - migration (“balance as-of `S`”)
  - withdrawal authorization (L1 portal)
- authenticated incoming transfers (“authoritative credit” via sender receipt + note match)
- define UI behavior for unmatched artifacts: do not show unmatched incoming note/log pairs as funds
- make replay / double-credit / double-withdraw attempts fail deterministically

### 1.2 Non-goals (for this first pass)

- device recovery / multi-device sync (not a priority yet)
- proving membership of old-rollup notes on the new rollup (no old state proofs)
- specifying all Aztec token internals; this doc is about _local accounting and attestations_

---

## 2. Key assumptions (from `TOKEN_MIIGRATION.md`)

- **Onboarding enrollment (permissioned, UX-first)**:
  - user registers App Attest key with Obsidion backend
  - backend verifies App Attest off-chain (P-384 chain / X.509 / counters / appId binding / etc.)
  - after successful verification, Obsidion enrolls the user into permissioned allowlists (see
    Identity + enrollment below)
- **Withdrawals (on-chain)**: withdrawals are verified on-chain using:
  - Aztec outbox message validity (as today), and
  - P-256 signature verification in Solidity (plus replay protection), and
  - an enrolled-key accumulator root (permissioned admin updates)
- **Stable identity across rollups (v0)**: for local DB + transfer receipts we use a **hybrid**
  identity:
  - `tpk_m`: the master tagging public key (a curve point)
  - `tpk_m_hash = H(tpk_m)` where `H` is Poseidon2 over `tpk_m.toFields()` (a single `Field`)
    - implementation note: `tpk_m.toFields()` is `[x, y, is_infinite]` and for public keys
      `is_infinite` MUST be `0`
  - `user_id` (giga-identifier, frozen v0):
    `user_id = poseidon2_hash_with_separator([p256_pubkey_hash_field, tpk_m_hash], SEP_USER_ID)`
    - `p256_pubkey_hash_field`: a Field representation of the device App Attest P-256 public key
      hash (exact conversion is portal-specific; must be consistent across TS/Noir/Solidity)
    - `SEP_USER_ID: u32 = 0x55534552` ("USER")
  - why bind to `tpk_m` (not Aztec address):
    - Aztec addresses change across rollup deployments, so binding enrollment to an address would
      break cross-rollup identity.
    - `tpk_m` is stable key material that can be used to derive the correct per-rollup address while
      keeping enrollment keyed to “the same user”.
- **Finality**: “withdrawable/migratable” balance is computed only from L1-final effects
  (represented by checkpoint numbers in the proven prefix).
- **Single asset**: this spec assumes a single token (no `asset_id` in receipts for now).
- **Transfer receipts**: for incoming transfers to count in the local ledger, we require:
  - an incoming note visible/decryptable in PXE, and
  - a matching sender-authorized receipt delivered via an encrypted private log (per-transfer App
    Attest assertion).
- **Receipt signing key (soundness-bug + rogue-client resistance)**: transfer receipts are
  authenticated by a **per-transfer App Attest assertion object** generated by the sender’s device
  under its enrolled **P-256 Secure Enclave key** (not an Aztec account key). The recipient (or the
  L1 portal via a `view` call) verifies:
  - the App Attest assertion signature under the enrolled P-256 pubkey, and
  - that the assertion binds to the exact transfer receipt payload (recipient, amount, `receipt_id`,
    domain separator), and
  - membership under the enrolled `user_id` root. This prevents rogue clients (exported Aztec keys /
    custom clients) from minting “authoritative” credits even if L2 is unsound, and prevents
    **mix-and-match binding attacks** where a valid device assertion is paired with a different
    Aztec account identity.

---

## 3. Security invariants (what must always hold)

Define these precisely before nailing schema details.

- **I1 (no inflation)**: the device’s `l1-final-balance` only increases due to externally verifiable
  receipts (deposit receipts and authenticated incoming transfers).
- **I2 (finality discipline)**: `l1-final-balance` excludes non-final history (only `checkpoint ≤ S`
  contributes to `l1-final-balance-as-of(S)`).
- **I3 (no replay)**: each credit/debit/authorization has a unique id; replays are rejected.
- **I4 (L1 outflow safety)**: the L1 portal never releases USDC unless it verifies:
  - a valid Aztec outbox message, and
  - a valid authorization signature bound to the correct user identity, destination, amount, nonce,
    and an L1-finality binding.
- **I5 (incoming transfer authenticity)**: an incoming transfer only increases balances if:
  - the recipient has a matching incoming note in PXE, and
  - the sender provides a valid **App Attest assertion object** under the sender’s enrolled P-256
    device key, and
  - the assertion binds to the exact transfer receipt payload (domain sep, recipient, amount,
    `receipt_id`, sender key material), and
  - the sender is an enrolled Obsidion user (membership under a permissioned allowlist root of
    `user_id`), and
  - the receipt is bound to the specific recipient (`recipient_user_id`) and unique `receipt_id`.

---

## 4. Identity, keys, and enrollment (placeholder)

### 4.1 Terminology

- `tpk_m`: Aztec master tagging public key (curve point).
- `tpk_m_hash`: `H(tpk_m)` (Poseidon2 over point fields).
- `user_id`: enrolled user identifier shared across migrate/withdraw/receipts:
  `user_id = H(p256_pubkey_hash_field, tpk_m_hash)` (Poseidon2 with separator; see above).
- `withdraw_key_p256`: the P-256 public key used for L1 withdrawal authorization (enrolled by
  permissioned admin updates).

### 4.2 Enrollment requirement

We need a one-time process that binds an Obsidion-approved device (App Attest verified off-chain)
to:

- an Aztec identity (`tpk_m`), and
- an App Attest device key identity (`p256_pubkey_hash_field`), and
- a single enrolled `user_id = H(p256_pubkey_hash_field, H(tpk_m))`, and
- a withdrawal key (`withdraw_key_p256`) that the L1 portal will accept.

Current shape (permissioned onboarding, UX-first):

- user registers App Attest with Obsidion backend
- backend verifies App Attest off-chain (TypeScript)
- after success, Obsidion admin updates:
  - **L2 allowlist root** for enrolled `user_id`s used by `migrate()` and transfer-receipt policy
  - **L1 portal enrolled-key root** (or mapping) for `withdraw_key_p256` used by exits/withdrawals

Withdrawals depend on:

- the L1 portal enrolled-key root (permissioned admin updates), and
- P-256 signature verification in Solidity, and
- Aztec outbox message validity.

#### Security note: backend/prover is primarily an availability dependency (not a correctness oracle)

Because the portal verifies a Groth16 proof for the P-384 chain checks, the backend should not be
able to enroll arbitrary attacker keys **without** producing a valid proof.

However, if Obsidion operates the only available prover infrastructure, the backend/prover can still
impact UX by **delaying/censoring** enrollments (availability).

#### Suggested mitigations (document + implement gradually)

- **Prover redundancy**: multiple independent cloud provers (and/or a fallback path) so enrollment
  cannot be censored by a single service.
- **Rate limits / quotas** on enrollment per user / per time window; anomaly detection (even if
  enrollments are permissionless, defend against spam).
- **Audit log + monitoring**: publish enrollment events; monitor for unusual spikes, repeated keys,
  or unexpected `user_id` mappings.
- **Revocation / rotation**:
  - ability to revoke an enrolled key (or mark it inactive)
  - ability for a user to enroll a new key and deprecate the old one
- **Option to harden later**: keep a path to upgrade to a proof-based permissionless enrollment
  mechanism (ZK) later without changing the receipt protocol or local DB semantics.

---

## 5. Ledger model (what the DB stores)

### 5.0 Incoming transfer credit rule (decision, before schema)

For transfers between Obsidion users, we treat “incoming transfer credit” as a **two-artifact
join**:

- **Incoming note**: a note created by the token contract and delivered to the recipient’s PXE.
- **Receipt log**: an encrypted private log (`emit_private_log`) containing the sender receipt data.

We only “honor” an incoming transfer (credit it into the local ledger balances) if **both**
artifacts are present and linkable:

- If **note exists but receipt log is missing**: do not credit.
- If **receipt log exists but note is missing**: do not credit.

Operationally, this implies:

- receipt log emission happens at the **application call site** (token contract transfer method),
  alongside note creation
- we use `emit_private_log` (not note-linked logs) for receipt delivery robustness
- unmatched artifacts are treated as non-authoritative and hidden from user balance UX

### 5.0.1 Linking receipt log ↔ note (`receipt_id`)

We introduce a `receipt_id` that both sides can compute and/or carry.

Decision (v0):

- `receipt_id` is a **sender-chosen random `Field`**, unique per transfer.
  - this keeps the transfer note minimal (close to `UintNote`) while still allowing robust joining
    between the incoming note and the receipt log.

Implementation note:

- we will use an Obsidion-specific note type (do not modify upstream `UintNote`) so the note can
  carry whatever minimal preimage fields are required to define `receipt_id` cleanly.

#### Tentative Obsidion transfer note (v0)

We introduce a note type for incoming transfers (name TBD) that stays as close as possible to
`UintNote` while still carrying a join key.

Minimal sketch:

- `amount: u128`
- `receipt_id: Field` (random, chosen by sender app)

#### How `receipt_id` is passed and stored (contract-side, v0)

The token transfer call constructs the note with explicit fields and emits the receipt log in the
same call. To keep the contract ABI small, the encrypted receipt log payload is passed via a PXE
capsule keyed by `receipt_id`.

Tentative flow for `transfer_private_to_private(from, to, amount, ...)`:

0. **No self-send**: the token contract rejects `from == to` for private-to-private transfers.
1. **Sender app chooses**:
   - `receipt_id` (random unique id; replay protection is by `receipt_id` uniqueness)
2. **Sender app stores** the encrypted receipt payload in PXE capsules:
   - `capsule_slot = receipt_id`
   - `capsule_value = encrypted_receipt_log` (already encrypted; padded to
     `PRIVATE_LOG_SIZE_IN_FIELDS`)
3. Token contract creates an **ObsidionTransferNote** for `to` that contains:
   - `amount, receipt_id`
4. Token contract loads the capsule at `receipt_id`, emits it via `emit_private_log`, and deletes
   the capsule entry best-effort.

#### Client-side pre-call sequence (exact, v0)

This sequence captures what the sender app does **before** and **at** contract call time.

```mermaid
sequenceDiagram
  participant SenderApp
  participant SE as Secure Enclave - App Attest
  participant PXE
  participant Token as ObsidionToken

  SenderApp->>SenderApp: Choose receipt_id
  SenderApp->>SenderApp: Build canonical receipt bytes (domain sep, recipient, amount, receipt_id, sender keys)
  SenderApp->>SenderApp: Compute clientDataHash = SHA256(canonical_receipt_bytes)
  SenderApp->>SE: generateAssertion(keyId, clientDataHash)
  SE-->>SenderApp: assertion object (authenticatorData + signature)
  SenderApp->>SenderApp: Decode assertion and normalize signature to raw 64 bytes (r,s)
  SenderApp->>SenderApp: Encrypt receipt payload for recipient
  SenderApp->>PXE: Store capsule at slot receipt_id
  SenderApp->>PXE: Call transfer_private_to_private with receipt_id
  PXE->>Token: Execute private call
  Token->>PXE: Load capsule by receipt_id
  Token->>Token: Create note amount and receipt_id
  Token->>Token: Emit encrypted receipt log
  Token->>PXE: Delete capsule by receipt_id
```

#### Recipient-side sequence (exact, v0)

This sequence captures what the recipient app does to decide whether an incoming transfer is safe to
credit into the local ledger.

```mermaid
sequenceDiagram
  participant RecipientApp
  participant PXE
  participant RPC1 as Trusted RPC
  participant L1P as L1 Portal - view
  participant LocalDB

  PXE-->>RecipientApp: Discover incoming transfer note (amount, receipt_id)
  PXE-->>RecipientApp: Discover matching private log (encrypted receipt payload)
  RecipientApp->>RecipientApp: Decrypt log and parse receipt payload fields

  RecipientApp->>LocalDB: If receipt_id already credited, ignore (replay)
  RecipientApp->>RecipientApp: Recompute canonical_receipt_bytes and clientDataHash
  RecipientApp->>RecipientApp: Derive sender_user_id from sender_tpk_m and sender_p256_pubkey_bytes

  Note over RecipientApp: Verification path (v0): call L1 portal view via trusted RPC
  RecipientApp->>RPC1: eth_call verifyTransferReceipt(...)
  RPC1->>L1P: verifyTransferReceipt(...) (view)
  L1P-->>RPC1: ok and sender_user_id
  RPC1-->>RecipientApp: ok and sender_user_id

  RecipientApp->>LocalDB: If verification ok, credit transfer_in and update balances
  RecipientApp->>RecipientApp: If verification fails, do not credit and keep hidden (diagnostic only)
```

If the capsule is missing, the transfer reverts (`"missing receipt capsule"`), so note creation and
receipt-log emission remain coupled.

Implementation reference: see `packages/aztec-contracts/contracts/obsidion_token/src/main.nr`.

Example (from `ObsidionToken.transfer_private_to_private`):

```noir
let encrypted_receipt_log_opt: Option<[Field; PRIVATE_LOG_SIZE_IN_FIELDS]> =
    capsules::load(self.address, receipt_id);
assert(encrypted_receipt_log_opt.is_some(), "missing receipt capsule");
let encrypted_receipt_log = encrypted_receipt_log_opt.unwrap();
self.context.emit_private_log(encrypted_receipt_log, PRIVATE_LOG_SIZE_IN_FIELDS);
capsules::delete(self.address, receipt_id);
```

Recipient-side linking:

- recipient decrypts the incoming note in PXE, recomputes (or reads) `receipt_id`
- recipient decrypts private logs and matches on `receipt_id`
- recipient only credits if **both** exist and match.
- UI policy: if unmatched note/log artifacts appear, keep them hidden from user-visible balances and
  transaction history by default (diagnostic-only unless explicitly inspected by developers).

### 5.0.2 Receipt log plaintext + membership check (v0)

Receipt logs are delivered via encrypted `emit_private_log`. The recipient decrypts them and treats
the plaintext as an application-level message.

Receipt log plaintext (tentative fields):

- `receipt_id: Field`
- `recipient_user_id: Field`
- `amount: u128`
- `sender_tpk_m_x: Field`, `sender_tpk_m_y: Field` (sender tagging public key)
- `sender_p256_pubkey_bytes: [u8; 65]` (X9.62 uncompressed point: `0x04 || x32 || y32`)
- `assertion_auth_data: [u8; 37]` (App Attest / WebAuthn-style authenticator data)
- `assertion_sig_raw64: [u8; 64]` (P-256 ECDSA signature normalized to raw `r||s`)

Membership check:

- recipient computes `sender_p256_pubkey_hash_field = HashToField(sha256(sender_p256_pubkey_bytes))`
  using the portal’s canonical conversion.
- recipient computes `tpk_m_hash = H(sender_tpk_m)` from `(sender_tpk_m_x, sender_tpk_m_y)` and
  then: `sender_user_id = H(sender_p256_pubkey_hash_field, tpk_m_hash)` (Poseidon2 + `SEP_USER_ID`).
- recipient verifies that `sender_user_id` is enrolled under the current allowlist root (Merkle
  membership for leaf `sender_user_id`; proof may be transported in the receipt log payload or
  fetched from an Obsidion service as an availability dependency).
- recipient verifies the App Attest **assertion object** under `sender_p256_pubkey_bytes` and checks
  that it binds to the exact receipt payload (see below).

#### Optional: L1 portal `view` verifier (recommended helper)

To avoid re-implementing App Attest verification logic across clients, the L1 portal should expose
an internal reusable verifier and a public `view` wrapper for “transfer receipt verification”. The
client can call this `view` via RPC and treat a successful result as “safe to credit”.

Mock-ish sketch (shape only; exact leaf hashing / Merkle hash function is portal-specific):

```solidity
/// @notice Verifies a sender-authorized transfer receipt for local crediting.
/// @dev View-only helper intended for clients. Does not mutate counters; replay is prevented by `receipt_id`
///      dedupe in the local DB.
function verifyTransferReceipt(
  // Domain binding:
  // (Bind the assertion to a specific chain + rollup deployment + bridge contract.)
  bytes32 expectedL2Bridge,
  uint256 expectedRollupVersion,
  // Receipt payload:
  bytes32 receiptId,
  bytes32 recipientUserId,
  uint128 amount,
  bytes32 senderTpkMX,
  bytes32 senderTpkMY,
  bytes calldata senderP256PubkeyBytes, // 65 bytes uncompressed
  // App Attest assertion material:
  bytes calldata assertionAuthData,     // 37 bytes
  bytes calldata assertionSigRaw64,     // 64 bytes (r||s)
  // Membership proof for leaf = user_id:
  uint256 merkleIndex,
  bytes32[] calldata merkleHashPath
) external view returns (bool ok, bytes32 senderUserId) {
  // 0) Domain-separate and recompute the canonical receipt bytes and bind the assertion to it.
  require(expectedL2Bridge == l2Bridge, "bridge mismatch");
  require(expectedRollupVersion == rollupVersion, "rollup mismatch");
  bytes32 domainSep = sha256(abi.encodePacked(
    "OBSIDION_TRANSFER_RECEIPT_V0",
    block.chainid,
    l2Bridge,
    rollupVersion
  ));
  bytes memory receiptBytes = encodeReceiptBytes(
    domainSep, receiptId, recipientUserId, amount, senderTpkMX, senderTpkMY, senderP256PubkeyBytes
  );
  bytes32 clientDataHash = sha256(receiptBytes);

  // 1) Verify the App Attest assertion under the sender's P-256 pubkey.
  //    (Includes RP ID hash checks, signature over (authData, clientDataHash), etc.)
  (bytes32 assertionSigR, bytes32 assertionSigS) = splitRawSig64(assertionSigRaw64);
  require(
    verifyAppAttestAssertionP256(assertionAuthData, assertionSigR, assertionSigS, senderP256PubkeyBytes, clientDataHash),
    "invalid assertion"
  );

  // 2) Bind pubkey + tpk_m into the enrolled user_id leaf.
  bytes32 p256PubkeyHashField = hashP256PubkeyToField(senderP256PubkeyBytes); // portal-canonical mapping
  bytes32 tpkMHash = poseidon2HashPoint(senderTpkMX, senderTpkMY);             // portal-canonical mapping
  senderUserId = poseidon2HashWithSeparator(p256PubkeyHashField, tpkMHash, SEP_USER_ID);

  // 3) Membership check under enrolled root.
  bytes32 root = computeMerkleRoot(senderUserId, merkleIndex, merkleHashPath);
  require(root == enrolledUserRoot, "not enrolled");

  return (true, senderUserId);
}
```

RPC trust note:

- A `view` call result is only as trustworthy as the RPC provider returning it. In v0 we assume the
  app uses **trusted RPC** (e.g. paid endpoints) and has **fallback providers** (failover) when the
  primary endpoint is down.
- If RPC correctness is a concern, clients should cross-check multiple providers or implement local
  verification.

#### Why we require per-transfer App Attest for incoming credits (v0)

In this model, the recipient does **not** generate an App Attest proof/signature for every incoming
transfer credit. Instead, the **sender** produces an App Attest assertion per transfer, and the
recipient verifies it before crediting.

Per transfer, the recipient credits only if it can verify:

- **note+receipt join**: both artifacts exist and match (`receipt_id`, `amount`)
- **genuine-app authorization**: sender App Attest assertion verifies under the enrolled P-256 key
  and binds to the receipt payload
- **sender membership**: derived `sender_user_id` is enrolled under the allowlist root

Rationale (why this is needed):

- Under a catastrophic L2 soundness bug, an attacker may be able to create “real” L2 notes and move
  them via custom/rogue clients. If incoming credits were authenticated only by Aztec keys (e.g.
  Schnorr under `tsk_m`), an attacker who exports keys could launder bug-minted value into
  “authoritative credits” recognized by Obsidion, and later migrate/withdraw it.
- Per-transfer App Attest prevents this: custom clients can’t produce valid assertions for Obsidion
  App ID under an enrolled Secure Enclave key.

This does add overhead, but it closes the specific “rogue client + soundness bug ⇒ withdrawable
value” gap.

Ultraminimal v0 note:

- in v0 we can treat membership as a simple, static view check (e.g. `isEnrolled(sender_user_id)`).
- later, we may want to record the L1 block / root we checked against (e.g. `enrollment_checked_at`)
  to make “as-of” semantics explicit and reproducible.

### 5.1 Core entities (suggested)

- **LedgerEntry**:
  - `entry_id` (unique)
  - `type` ∈ {deposit_receipt, deposit_claim, transfer_in, transfer_out, withdraw_intent,
    withdraw_finalized, migrate}
  - `amount` (u128)
  - `checkpoint_number` (optional at creation; must be resolvable later)
  - `finality_status` ∈ {l2_mined, l1_final}
  - `external_ref` (e.g. L1 `(txHash, logIndex)` for deposit receipts; outbox msg id for
    withdrawals)
  - `counterparty` (optional; sender/recipient user_id if applicable)
  - `receipt_id` (optional; required for transfer_in / transfer_out)
  - `created_at` (local time, diagnostic only)

### 5.2 Derived balances

- **l2-final-balance**: includes L2-mined effects (for UX)
- **l1-final-balance**: includes only effects that are L1-final
- **l1-final-balance-as-of(S)**: includes only effects with `checkpoint_number ≤ S` (migration
  snapshot view)

### 5.3 Finality tagging and checkpoint resolution (Alpha concrete path)

Current implementation path (validated against `aztec-packages` APIs):

1. For each ingested effect with `tx_hash`, call Aztec node `getTxReceipt(txHash)` and read
   `receipt.blockNumber`.
2. **Alpha temporary mapping**: `checkpoint_number = block_number`.
3. Query L1 rollup contract tips (`getTips()` or `getProvenCheckpointNumber()`) and use
   `proven_checkpoint` as the finality boundary.
4. Mark an effect as L1-final when `effect.checkpoint_number <= proven_checkpoint`.

Why this is temporary:

- In current code, block/checkpoint conversion is explicitly marked deprecated for future
  multi-block-per-checkpoint support.
- Once multiple blocks per checkpoint are live, DB must use an explicit checkpoint field from
  protocol APIs and stop inferring from block numbers.

TODO (reorg handling, deferred):

- TODO: define and implement explicit prune/reorg rollback behavior for local state.
- TODO: define watcher behavior for chain-tip rewinds and reconciliation windows.
- TODO: switch checkpoint extraction to native checkpoint APIs once exposed everywhere.

---

## 6. Signed messages (App Attest + transfer receipts)

### 6.1 Canonical hash input

All signed payloads must be domain-separated and bind (as applicable to the operation):

- protocol / app domain separator
- sender identity binding (`user_id` or its preimage components; v0
  `user_id = H(p256_pubkey_hash_field, H(tpk_m))`)
- operation type (withdraw vs migrate vs transfer receipt)
- `amount`
- replay protection (`nonce` / `request_id`)
- destination binding (withdraw recipient on L1)
- finality binding (e.g. snapshot `S` for migrate; or “balance root id” for withdraw)

#### 6.1.0 Migration authorization (v0, App Attest)

The local DB computes a user’s **migratable balance** “as-of snapshot `S`” (where `S` is an L1-final
checkpoint boundary). The new L2 bridge stores `snapshot_checkpoint = S` in contract state and
treats it as frozen for the migration epoch.

To make migration safe under gas sponsorship, the App Attest assertion used by `migrate()` MUST bind
to:

- `domain_sep_migrate` (binds chain id + new L2 bridge contract + rollup version)
- `user_id = H(p256_pubkey_hash_field, H(tpk_m))`
- `expected_recipient` (derived from `tpk_m` and the account model constants)
- `snapshot_checkpoint = S` (finality binding)
- `amount` (migratable amount as-of `S`)
- `rollup_version`

Gas sponsorship note (privacy trade-off):

- `migrate()` is authorized by the user’s device, but a relayer may submit the already-formed tx
  and/or pay fees on the user’s behalf (gas sponsorship).
- This is safe because **recipient and amount are bounded** by the signed/verified payload and the
  circuit mints only to `expected_recipient`.
- Gas sponsorship is voluntary and may leak to the relayer the user’s `expected_recipient` and
  `amount` being migrated (even though the call is private on-chain).
- v0 migration is intentionally **single-shot** per epoch if the migration nullifier is independent
  of `amount`: the attested `amount` must be the full “migratable balance as-of `S`”.

#### 6.1.1 Transfer receipt authorization (v0, App Attest)

Receipt payload fields that the App Attest assertion MUST bind to (preimage, frozen v0):

- `domain_sep_transfer_receipt` (must bind: L1 chain id, L2 bridge contract, rollup version)
- `recipient_user_id`
- `amount`
- `receipt_id`
- `sender_tpk_m_x`, `sender_tpk_m_y`
- `sender_p256_pubkey_bytes`

Domain separator (frozen v0):

- `domain_sep_transfer_receipt` is the 32-byte digest:
  `sha256( "OBSIDION_TRANSFER_RECEIPT_V0" || uint256_be(chain_id) || bytes32(l2Bridge) || uint256_be(rollupVersion) )`
  where:
  - `"OBSIDION_TRANSFER_RECEIPT_V0"` is ASCII bytes (no length prefix)
  - `uint256_be(x)` is 32-byte big-endian encoding
  - `l2Bridge` is the Aztec L2 bridge contract address as a `bytes32` (same value used by the L1
    portal)

ClientDataHash binding (required):

- sender computes `canonical_receipt_bytes = encode_receipt_bytes(...)` using a frozen byte encoding
  of the receipt payload fields above.
- sender computes `clientDataHash = sha256(canonical_receipt_bytes)`.
- sender calls `DCAppAttestService.generateAssertion(keyId, clientDataHash)` to produce an assertion
  object (CBOR containing `authenticatorData` and an ECDSA P-256 signature).
- sender decodes the assertion object locally and normalizes the signature to raw 64-byte `r||s`.

Canonical receipt byte encoding (frozen v0):

Let `be32(x: Field)` be the canonical 32-byte big-endian encoding of an Aztec `Field` (same across
TS/Noir/Solidity when interpreting as a 254-bit value). Let `u128be(amount)` be 16-byte big-endian.

```
canonical_receipt_bytes :=
  be32(domain_sep_transfer_receipt)
  || be32(recipient_user_id)
  || u128be(amount)
  || be32(receipt_id)
  || be32(sender_tpk_m_x)
  || be32(sender_tpk_m_y)
  || sender_p256_pubkey_bytes   // exactly 65 bytes
```

This defines exactly what the App Attest assertion is binding to. The recipient recomputes the same
bytes before verification.

Verification (recipient-side):

- recipient verifies:
  - **receipt binding**: recompute `canonical_receipt_bytes` from receipt payload fields and derive
    `clientDataHash`
  - **assertion validity**: verify App Attest assertion signature under `sender_p256_pubkey_bytes`
    against the expected assertion digest for this `clientDataHash` and `assertion_auth_data`
  - **membership binding**:
    - recompute `sender_p256_pubkey_hash_field = HashToField(sha256(sender_p256_pubkey_bytes))`
    - recompute `sender_user_id = H(sender_p256_pubkey_hash_field, H(sender_tpk_m))`
    - verify Merkle inclusion of `sender_user_id` under the allowlist root
  - **note+receipt join**: both artifacts exist and match (`receipt_id`, `amount`)
  - **replay protection**: dedupe on `receipt_id` (reject duplicates)

Trusted-RPC note (v0):

- In v0, the app may call an L1 portal `view` verifier to perform assertion+membership verification
  (instead of shipping full TS verification in the client).
- This means the client must use **trusted RPC** infrastructure (e.g. a paid endpoint) and have a
  fallback strategy (multiple providers / failover) when the primary RPC is down.
- If RPC correctness is a concern, clients should cross-check the view result across multiple RPCs
  or implement local verification.

#### 6.1.2 Log transport size feasibility (Aztec private logs, v0)

Aztec private logs are tightly size-bounded:

- `PRIVATE_LOG_SIZE_IN_FIELDS = 18` (protocol constant)
- ciphertext payload is `17` fields (1 field is reserved for the tag)
- under the default message encryption, one log can carry at most `14` plaintext fields.

For arbitrary byte payloads, a safe packing rule is ~31 bytes per field (to avoid producing invalid
field elements). That yields \(\approx 14 × 31 = 434\) bytes capacity per private log.

Preferred layout (comfortable margin; fits in a single private log):

- `receipt_id`: 32 bytes (Field)
- `recipient_user_id`: 32 bytes (Field)
- `amount`: 16 bytes (u128)
- `sender_tpk_m_x`, `sender_tpk_m_y`: 64 bytes (2 Fields)
- `sender_p256_pubkey_bytes`: 65 bytes (uncompressed `0x04||x||y`)
- `assertion_auth_data`: 37 bytes
- `assertion_sig_raw64`: 64 bytes (`r||s`)

Total: \(32 + 32 + 16 + 64 + 65 + 37 + 64 = 310\) bytes, which packs comfortably within the ~434
byte budget.

Packing note (bytes → private log fields):

- When storing the receipt plaintext inside the encrypted `emit_private_log` payload, pack bytes
  into `Field`s conservatively (e.g. **31 bytes per field**) to avoid producing invalid field
  elements.
- The exact packing helper should be shared between sender and recipient implementations.

---

## 7. Remaining open questions (after locking v0 transfer receipts)

1. **Enrollment**: what is the exact mechanism that binds `user_id` to an L1-verifiable
   `enrolled_withdraw_key`?

   - what does the portal store (mapping keyed by `user_id`? by EOA? by some commitment)?
   - what is the minimum App Attest material required at enrollment time?
   - what exactly is proven in the Groth16 circuit (P-384 checks, Apple root, key id ↔ pubkey
     binding)?
   - is enrollment permissionless given a proof, or permissioned to Obsidion backend?
   - what are the revocation/rotation semantics?

2. **Withdrawal authorization payload** (direct sig verification on L1):

   - what is the exact Solidity-verifiable message?
   - what is the nonce model (per-user counter vs random request ids)?
   - what is the “L1-finality binding” included in the authorization (snapshot `S`? proven
     checkpoint tip? ledger root id)?
   - how is the enrolled key referenced (merkle leaf format, key id, leaf hash)?

3. **Incoming transfers (receipt protocol)**:

   The v0 receipt payload, App Attest binding, and log size feasibility are locked above. Remaining
   choices are:

   - **membership proof transport**:
     - (a) include Merkle inclusion proof in the encrypted receipt log payload, or
     - (b) recipient obtains membership proof by querying L1 / caching tree paths (availability
       dependency)
   - **verification location**:
     - use the L1 portal `view` verifier via trusted RPC (with failover), or
     - implement local verification in the client (heavier, but reduces RPC trust)
   - **replay + dedupe semantics**:
     - v0: dedupe on `receipt_id` only
     - decide whether to additionally persist “as-of enrolled root” metadata for reproducibility
       later

4. **What is attested**: per-entry receipts vs periodic ledger roots vs “balance-only as-of `S`”?

   - how auditable/debuggable does this need to be?
   - what minimum data must be stored to recompute/verify balances deterministically?

5. **Finality tagging**: how does the DB obtain `checkpoint_number` for each relevant effect and
   classify it as L1-final?
   - record at ingestion time vs resolve later
   - does the DB implement reorg rollback, or only maintain two views (`l2-final-balance` vs
     `l1-final-balance`)?

Current Alpha baseline:

- note/log discovery yields `tx_hash`
- `tx_hash -> getTxReceipt(tx_hash).blockNumber`
- `checkpoint_number := block_number` (temporary Alpha assumption)
- `proven_checkpoint` comes from L1 rollup contract tips

TODO:

- finalize reorg rollback strategy
- migrate to explicit checkpoint APIs when block/checkpoint diverge

---

## 8. Next steps

- answer the 5 questions above with concrete message formats and state transitions
- once chosen, lock a minimal DB schema + invariants + property tests
