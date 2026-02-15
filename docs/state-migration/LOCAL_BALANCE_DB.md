# Local Balance DB (App Attest–Gated): spec sketch

> **Scope**: define the on-device local ledger (“local balance DB”) and what App Attest signs so
> that:
>
> - `migrate()` can safely re-issue balances “as-of snapshot `S`”, and
> - the L1 portal can safely release USDC on withdrawals via **direct signature verification on L1**
>   (without parsing Apple certificate chains per withdrawal).

---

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
- **Stable identity across rollups (v0)**: for local DB + transfer receipts we use Aztec account key
  material:
  - `tpk_m`: the master tagging public key (a curve point)
  - `user_id = H(tpk_m)` where `H` is Poseidon2 over `tpk_m.toFields()` (a single `Field`)
- **Finality**: “withdrawable/migratable” balance is computed only from L1-final effects
  (represented by checkpoint numbers in the proven prefix).
- **Single asset**: this spec assumes a single token (no `asset_id` in receipts for now).
- **Transfer receipts**: for incoming transfers to count in the local ledger, we require:
  - an incoming note visible/decryptable in PXE, and
  - a matching sender-signed receipt delivered via an encrypted private log.
- **Receipt signing key**: transfer receipts are signed by the sender using an Aztec account signing
  key derived from the user’s secret key material (e.g. `tsk_m` / signing key derivation), and
  verified under the sender’s public key material (see receipt plaintext below).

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
  - the sender receipt signature verifies under the sender’s `tpk_m` (or designated signing public
    key), and
  - the sender is an enrolled Obsidion user (membership under a permissioned allowlist root), and
  - the receipt is bound to the specific recipient (`recipient_user_id`) and unique `receipt_id`.

---

## 4. Identity, keys, and enrollment (placeholder)

### 4.1 Terminology

- `tpk_m`: Aztec master tagging public key (curve point).
- `user_id`: identifier used in receipts and local DB: `user_id = H(tpk_m)` (Poseidon2 over point
  fields).
- `withdraw_key_p256`: the P-256 public key used for L1 withdrawal authorization (enrolled by
  permissioned admin updates).

### 4.2 Enrollment requirement

We need a one-time process that binds an Obsidion-approved device (App Attest verified off-chain)
to:

- an Aztec identity (`tpk_m`, and thus `user_id = H(tpk_m)`), and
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
  participant AztecSigner
  participant PXE
  participant Token as ObsidionToken

  SenderApp->>SenderApp: Choose receipt_id
  SenderApp->>SenderApp: Build receipt plaintext and Poseidon2 hash
  SenderApp->>AztecSigner: Sign receipt hash with Aztec account key
  AztecSigner-->>SenderApp: Return sender_sig
  SenderApp->>SenderApp: Encrypt receipt payload for recipient
  SenderApp->>PXE: Store capsule at slot receipt_id
  SenderApp->>PXE: Call transfer_private_to_private with receipt_id
  PXE->>Token: Execute private call
  Token->>PXE: Load capsule by receipt_id
  Token->>Token: Create note amount and receipt_id
  Token->>Token: Emit encrypted receipt log
  Token->>PXE: Delete capsule by receipt_id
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
- `sender_user_id: Field` (v0: `H(sender_tpk_m)`)
- `sender_tpk_m`: sender tagging public key (serialized as fields; e.g. `tpk_m.x, tpk_m.y`)
- `recipient_user_id: Field`
- `amount: u128`
- `sender_sig`: Schnorr signature over the receipt message (see below; field encoding TBD)

Membership check:

- recipient checks `H(sender_tpk_m) == sender_user_id` and verifies `sender_sig` under
  `sender_tpk_m`.
- recipient checks that `sender_user_id` is an **enrolled Obsidion user** under the current
  allowlist root (root is committed on-chain; membership proofs can be transported in the receipt
  log or fetched from an Obsidion service as an availability dependency).

#### Why the recipient does not App Attest each incoming transfer (v0)

In this model, the recipient does **not** generate an App Attest proof/signature for every incoming
transfer credit.

Instead, per transfer, the recipient verifies:

- **note+receipt join**: both artifacts exist and match (`receipt_id`, `amount`)
- **sender authorization**: `sender_sig` verifies under `sender_tpk_m`
- **sender membership**: `sender_user_id` is enrolled under the allowlist root

This is sufficient because App Attest’s primary role in the overall system is to protect **local
ledger integrity and outflows** (withdrawals/migration), not to authenticate inbound credits:

- If a recipient device is compromised and lies about inbound credits, that should not by itself
  enable L1 value to leave the system, because **outflows are independently gated** (e.g. by the L1
  withdrawal gate and/or by `migrate()` identity binding + replay protection).
- Authenticity of an incoming transfer comes from the **sender** (signature + membership), not from
  the recipient device attesting “I saw a credit.”

Per-transfer App Attest would therefore add significant overhead without closing a core correctness
gap, as long as outflow gates remain strict.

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

## 6. Signed messages (what App Attest signs)

### 6.1 Canonical hash input

All signatures must be domain-separated and bind:

- protocol / app domain separator
- `user_id` (v0: `H(tpk_m)`)
- operation type (withdraw vs migrate vs transfer receipt)
- `amount`
- replay protection (`nonce` / `request_id`)
- destination binding (withdraw recipient on L1)
- finality binding (e.g. snapshot `S` for migrate; or “balance root id” for withdraw)

#### 6.1.1 Transfer receipt signature (v0, tentative)

Receipt message fields (preimage, frozen v0):

- `domain_sep_transfer_receipt` (must bind: chain id, rollup id, token address)
- `sender_user_id = H(sender_tpk_m)`
- `recipient_user_id`
- `amount`
- `receipt_id`

Hashing:

- `domain_sep_transfer_receipt = poseidon2_hash_with_separator([chain_id, rollup_id, token_address], SEP_RECEIPT_DOMAIN)`
- `msg_hash_field = poseidon2_hash_with_separator([domain_sep_transfer_receipt, sender_user_id, recipient_user_id, amount, receipt_id], SEP_RECEIPT_MSG)`

Signing:

- sender produces a **Schnorr signature (Grumpkin)** under `sender_tsk_m` / derived signing key,
  verifiable under `sender_tpk_m`.
- signature encoding for logs (v0): represent Schnorr signature as fields (e.g. the same packing as
  `SchnorrSignature.toFields()` on mobile), so it can be carried in `emit_private_log`.

Verification:

- recipient verifies:
  - `H(sender_tpk_m) == sender_user_id`
  - Schnorr signature under `sender_tpk_m`
  - sender membership (allowlist root)
  - and the note+receipt join (`receipt_id`, `amount`)

---

## 7. The 3–5 first questions to answer (to unblock a real spec)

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

   - what is the exact receipt plaintext schema and canonical encoding?
     - recommended fields:
       `domain_sep, sender_user_id, sender_tpk_m, recipient_user_id, amount, receipt_id`
   - what exact key signs the receipt?
     - v0: sender’s Aztec signing key (Schnorr over Grumpkin), verifiable under `sender_tpk_m`
   - where does sender-key membership proof come from?
     - (a) include Merkle inclusion proof in the encrypted receipt log payload, or
     - (b) recipient obtains membership proof by querying L1 / caching tree paths
   - dedupe rule: recipient local DB dedupes on `receipt_id` (reject replays)
   - non-forwardability rule: receipt signature must bind `recipient_user_id`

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
