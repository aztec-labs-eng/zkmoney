# Local Ledger DB + Enrollment + Assertion-Only Receipts (v2, draft)

Last updated: 2026-02-20

> **Status**: Draft intended to (a) reduce inconsistencies between `LOCAL_LEDGER_V1.md` and
> `DESIGN_DOCUMENT.md`, and (b) provide a DB-oriented “protocol surface” to implement against. This
> document is allowed to be wrong/incomplete as we iterate on implementation, but it tries to make
> deviations explicit.

---

## 0. What changed vs v1 (high-signal deltas)

### 0.1 Receipt join key

`LOCAL_LEDGER_V1.md` joined receipts to notes by `note_hash_inner`, which required a fork for
caller-provided note randomness. Our current token prototype instead carries an explicit join key
(`receipt_id`) inside the recipient output note and emits the encrypted receipt log keyed by the
same `receipt_id`.

**v2 decision**:

- **Primary join key**: `receipt_id` (Field) embedded in the recipient’s output note.
- **Secondary binding**: the receipt plaintext still includes `note_hash_inner` and the recipient
  verifies it matches the received note.
- **Change notes**: always use `receipt_id = 0` and are never receipt-gated.

This aligns with the contract prototype (`ObsidionTransferNote { value, receipt_id }`) and avoids
the “explicit randomness” fork as a _receipt-join requirement_.

### 0.2 Migration identity binding

We keep the v1 identity definition: `user_id` binds a device key to Aztec identity material
(`tpk_m_hash`). v2 makes that binding _non-optional_ for migration: `migrate()` must recompute and
enforce the binding inside the proof/circuit to prevent mix-and-match.

### 0.3 Deposit provenance uses a “stealth sweep” model

v2 assumes deposits are performed via **CREATE2 stealth sweep addresses**:

- L1 funds are transferred to a CREATE2 address with **no private key**.
- L2 claim mints by proving L1 balance + knowledge of the CREATE2 salt.
- Bot sweep to the portal is background cleanup (not on the mint critical path).

This changes how the local ledger “credits deposits from L1” (see §6).

---

## 1. Goals / non-goals (unchanged spirit from v1)

### 1.1 Goals

- Maintain an on-device local ledger that computes:
  - **UX/spendable balance** (L2-mined view)
  - **Authoritative balance** (credit-gated view)
  - **Withdrawable/migratable balance** (authoritative + finality-disciplined view)
- Under a catastrophic L2 soundness bug, do **not** treat arbitrary L2-minted notes as
  authoritative.
- Keep L1 `withdraw()` cheap by verifying only assertion(s) under an enrolled P-256 key.

### 1.2 Non-goals (still)

- Eliminating trusted-RPC assumptions entirely.
- Full formal reorg rollback logic in the first implementation.
- Multi-device sync.

---

## 2. Identity (frozen)

We standardize on one enrolled identifier and one stable identity anchor:

- `p256_pubkey_bytes`: 65 bytes, X9.62 uncompressed (`0x04 || x32 || y32`).
- `p256_pubkey_hash_field`: `sha256(p256_pubkey_bytes)` mapped to a field via the portal-canonical
  bytes→field function (must match TS/Noir/Solidity).
- `tpk_m`: Aztec master tagging public key (stable across rollups).
- `tpk_m_hash`: `Poseidon2(tpk_m.toFields())` with `is_infinite == 0`.
- `SEP_USER_ID`: constant domain separator (e.g. `"USER"` as u32).

**Enrolled `user_id`**:

\[ \texttt{user_id} := \texttt{Poseidon2Sep}(\texttt{p256_pubkey_hash_field},\ \texttt{tpk_m_hash},\
\texttt{SEP_USER_ID}) \]

**Interpretation**:

- `tpk_m_hash` is the stable identity anchor.
- `user_id` is a device-enrollment identifier that changes on device-key rotation.

---

## 3. Enrollment registry (L1 source of truth)

We assume the L1 portal exposes:

- `isEnrolledUser(user_id) -> bool` (optionally with expiry semantics)
- `getEnrolledRoot() -> bytes32` (Merkle accumulator root over `user_id` leaves)

v2 does **not** require clients to verify Apple certificate chains; that is amortized at enrollment.

---

## 4. Canonical “assertion-only” model (recap)

For any operation-specific canonical byte string `M`:

- `clientDataHash = SHA256(M)`
- obtain App Attest assertion under enrolled P-256 key over `clientDataHash`
- normalize ECDSA signature to raw 64-byte `r||s` for transport/storage

All payloads MUST be domain-separated and bind enough context to prevent cross-protocol replay:

- operation tag
- chain/rollup binding
- contract address binding (where applicable)

Exact byte encodings should be locked once implemented in SDKs.

---

## 5. Transfer receipts (incoming credit gating)

### 5.1 Motivation (unchanged)

Under an L2 soundness bug, an attacker may fabricate notes. The local ledger must only credit
incoming value as authoritative if it is joined to a receipt signed by an enrolled device key.

### 5.2 v2 join and dedupe model

#### Join key (primary): `receipt_id`

Every receipt-gated transfer output note to the recipient embeds:

- `receipt_id: Field` — a sender-chosen random identifier

Recipients join:

- note → receipt by `receipt_id`

This matches the current token prototype note type:

- `ObsidionTransferNote { value: u128, receipt_id: Field }`

#### Secondary binding: `note_hash_inner`

The receipt plaintext MUST include `note_hash_inner` (inner note hash observed by PXE for the
received note). Recipient verifies:

- `receipt.note_hash_inner == note.note_hash_inner`
- `receipt.amount == note.amount`

This prevents “receipt_id points to garbage” from being credited.

#### Dedupe

The local DB MUST dedupe receipts by:

- primary: `receipt_id` (unique)
- secondary safety: `(sender_user_id, receipt_id)` (if you ever allow multiple sender scopes)

### 5.3 Note classes and `receipt_id = 0`

We distinguish:

- **Incoming receipt-gated note**: `receipt_id != 0` → requires a valid receipt to be credited.
- **Change note / self output note**: `receipt_id == 0` → never requires a receipt.

Rationale:

- Change notes are produced by _your own outgoing transfer_ and are validated by local intent +
  accounting. Attaching receipts to change notes would double assertion work with little security
  benefit.

### 5.4 Receipt plaintext fields (v2)

Receipt plaintext (encrypted to recipient and transported via private logs) should contain at least:

- `note_hash_inner: Field`
- `receipt_id: Field`
- `recipient_user_id: Field`
- `amount: u128`
- `sender_tpk_m_hash: Field`
- `sender_p256_pubkey_bytes: [u8; 65]`
- `assertion_auth_data: [u8; 37]`
- `assertion_sig_raw64: [u8; 64]`

### 5.5 What the sender assertion signs (v2)

The sender’s assertion MUST bind at least:

- domain separator for transfer receipts
- `note_hash_inner`
- `receipt_id`
- `recipient_user_id`
- `amount`
- sender identity material (`sender_tpk_m_hash`, `sender_p256_pubkey_bytes`)
- (recommended) chain/rollup + token contract address binding

### 5.6 Recipient verification (authoritative credit rule)

Recipient credits an incoming transfer as authoritative **only if**:

- **Note exists**: recipient has a note with `receipt_id != 0` and amount `amount`.
- **Receipt exists**: receipt decrypts and parses, and `receipt.receipt_id == note.receipt_id`.
- **Receipt binds the note**: `receipt.note_hash_inner == note.note_hash_inner` and amount matches.
- **Enrollment**:
  - compute
    `sender_user_id = Poseidon2Sep(sha256_to_field(sender_p256_pubkey_bytes), sender_tpk_m_hash, SEP_USER_ID)`
  - call L1 portal `isEnrolledUser(sender_user_id)` via trusted RPC
- **Assertion validity**: verify App Attest assertion over canonical receipt payload bytes.
- **Dedupe**: `receipt_id` has not previously been accepted.

If any check fails, the note is treated as **non-authoritative**.

---

## 6. Deposits: how L1 value becomes creditable (v2)

Deposits are special because we do not want to require App Attest at L1 transfer time, but we also
must not automatically treat any L2-minted note as authoritative under L2 bugs.

v2 documents a deposit model intended to reduce reliance on inbox-message claiming and remove
front-running/redirect concerns by using L1 transfers to addresses with **no private key**.

### 6.1 CREATE2 stealth sweep addresses → L2 mint

This is an alternate model intended to reduce reliance on the inbox-claim mechanism and remove
front-running/redirect concerns by using L1 transfers to addresses with **no private key**.

#### L1 deposit

- Sender does `ERC20.transfer(stealthAddr, amount)` (plain transfer).
- `stealthAddr` is a CREATE2 output derived from a secret salt and a constant initcode hash.

#### L2 claim (mint)

Recipient (or relayer) submits an Aztec tx proving:

1. **Balance**: an MPT proof that `balanceOf(stealthAddr) >= amount` against a committed L1 state
   root/header.
2. **Ownership**: `CREATE2(factory, salt, initCodeHash) == stealthAddr`.

Bridge mints immediately and emits a nullifier to prevent double-claim.

#### Bot sweep (background)

Permissionless bots later deploy the CREATE2 executor and sweep funds into the portal (taking a
fee). This reconciles custody but is not on the mint critical path.

#### Local-ledger credit rule

A stealth-sweep deposit becomes creditable only after the app verifies and records:

- the L1 transfer event to `stealthAddr` (token, amount, `(l1_tx_hash, log_index)`), and
- the L2 claim that referenced a particular L1 header/root, and
- an App Attest assertion binding:
  - the L1 transfer event id `(l1_tx_hash, log_index)`, and
  - the minted note (`note_hash_inner`), and
  - the stealth address (or salt commitment), and
  - the L1 header/root reference used for the storage proof.

**Critical invariant**: dedupe deposits by `(l1_tx_hash, log_index)` of the ERC20 `Transfer` event
to the stealth address.

#### Finality note

If claims are allowed against non-final L1 roots, a reorg could invalidate the transfer after mint.
v2 assumes claims should be gated to sufficiently finalized L1 headers (or an explicit rollback
policy exists).

#### One-time address note: codehash-gating and reuse hazards

Stealth addresses in this model are intended to be **one-time** deposit addresses.

- If the sweep mechanism deploys code at `stealthAddr` (e.g. a 1-byte STOP stub or a minimal
  forwarder), the L2 claim can additionally require an L1 proof that:
  - `codehash(stealthAddr)` is the “empty” codehash at claim time (i.e. address not yet deployed),
    so a claim cannot be replayed after a sweep/deploy.
- Address reuse is still an application hazard: a user can always mistakenly send funds again to a
  previously used `stealthAddr`. Contracts cannot prevent ERC20 transfers to them. Operationally,
  the UI must rotate/refresh deposit addresses and treat old addresses as “expired”.
- Refundability (if desired) must be designed so it does not reintroduce a private-key race (the
  CREATE2 “no private key” property is what makes immediate mint safe).

---

## 7. Local DB: core stored facts (DB-first sketch)

### 7.1 Suggested tables (minimum viable)

#### `note_annotations` (Obsidion-only; does NOT mirror PXE)

PXE already persists `NoteDao` (including active/nullified handling and reorg rollback). The local
ledger DB should **not** duplicate PXE’s note store. Instead, it stores only Obsidion-specific
decisions and provenance references needed for “authoritative” accounting.

Suggested fields:

- `note_index` (bytes32/bigint): global note-hash-tree leaf index from PXE (`NoteDao.index`).
- `note_hash_inner` (Field): inner note hash from PXE (`NoteDao.noteHash`), used as a secondary
  binding for receipts/provenance.
- `receipt_id` (Field): from note preimage (0 for non-receipt notes).
- `authoritative_status` enum: `{unknown, non_authoritative, authoritative}`
- `provenance_type` enum: `{deposit, receipt, change_derived}`
- `l1_event_id` (optional): `(l1_tx_hash, log_index)` for deposit provenance.
- `decided_at_checkpoint` (optional): when the app decided/verified authoritative status.

**Important**: note liveness (`active` vs `nullified`) and note amounts are read from PXE at query
time; they are not stored here.

#### `receipts`

- `receipt_id` (Field, unique)
- `note_hash_inner` (Field)
- `amount` (u128)
- `recipient_user_id` (Field)
- `sender_tpk_m_hash` (Field)
- `sender_p256_pubkey_bytes` (bytes65)
- `assertion_auth_data` (bytes37)
- `assertion_sig_raw64` (bytes64)
- `verification_status` enum + error string

#### `ledger_entries`

Append-only journal sufficient to recompute balances:

- `entry_id`
- `type` enum: `{deposit, transfer_in, transfer_out, withdraw_intent, withdraw_finalized, migrate}`
- `amount` (u128)
- `checkpoint_number` + `finality_status` enum: `{l2_mined, l1_final}`
- `l2_tx_hash` (optional)
- `l1_event_id` (optional): `(l1_tx_hash, log_index)` — **unique for deposits**
- `note_hash_inner` (optional)
- `receipt_id` (optional)
- `counterparty_user_id` (optional)

### 7.2 Derived balances

- **UX spendable**: sum of PXE **active** notes for the token contract.
- **Authoritative spendable**: sum of PXE **active** notes whose `note_index` (or `note_hash_inner`)
  appears in `note_annotations` with `authoritative_status=authoritative`.
- **Withdrawable/migratable**: authoritative spendable further filtered by finality boundary (e.g.,
  note inclusion checkpoint ≤ `S`), using PXE note metadata + the chosen checkpoint mapping.

Sender-side invariant: outgoing receipt-bearing transfers MUST spend only authoritative inputs to
avoid “toxic value laundering.”

### 7.3 Balance computation and caching policy (recommended)

We distinguish between **correctness-critical preflight** computations and **UI caching**:

- **Preflight recompute (required)**: before any value-sensitive action (at minimum: private
  transfer, withdrawal/exit intent, migration), the client MUST recompute the relevant balance(s)
  from source-of-truth state (PXE active notes + local authoritative annotations + finality
  filters). Do not rely on cached totals when deciding whether an action is allowed.

- **UI cached balances (optional)**: the app MAY display cached derived balances for responsiveness,
  as long as the cache is treated as a materialized view and is updated/invalidated whenever the
  underlying inputs change.

**Invalidation triggers** (non-exhaustive):

- PXE note set changes (new notes, nullifications, unnullifications / reorg rollback)
- a receipt/deposit verification result changes a note’s `authoritative_status`
- finality inputs change (proven checkpoint tip advances, snapshot boundary `S` changes)
- new ledger entries are appended (transfer out, withdraw intent/finalized, migrate)

**Occasional full recompute** (recommended): to prevent cache drift (missed events, app restarts,
long offline periods), periodically rebuild derived balances from the DB/PXE view, e.g. on app
startup, after reorg handling, and after a large sync catch-up.

---

## 8. Migration (v2 binding requirements)

Migration must prevent mix-and-match between:

- device key (P-256 pubkey that verifies the assertion), and
- Aztec identity (tpk material / recipient address).

**v2 requirement**:

- `migrate()` recomputes `tpk_m_hash` from a `tsk_m` PoK (or otherwise binds the caller to tpk),
- recomputes `user_id` from `(p256_pubkey_hash_field, tpk_m_hash)`,
- verifies Merkle inclusion for that `user_id` under the snapshot root,
- derives the unique expected recipient from `tpk_m` and enforces
  `msg_sender == expected_recipient`,
- assertion binds to
  `(user_id, expected_recipient, amount, snapshot_checkpoint, domain, epoch/rollup_version)`.

---

## 9. Known gaps / open questions (explicit)

- **Canonical bytes**: lock exact byte encodings for receipt, deposit-claim, withdraw, migrate.
- **Enrollment history queries**: receipt verification currently checks `isEnrolledUser` “now”
  (TOCTOU).
- **Finality + reorg handling**: decide the boundary source of truth (checkpoints) and a rollback
  policy.
- **Receipt discovery**: current approach assumes recipients can discover and decrypt the receipt
  log corresponding to `receipt_id` (tagging/index coordination and/or capsule mechanics).
