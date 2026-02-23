# Local Ledger DB + Enrollment + Assertion-Only Receipts (v1)

Last updated: 2026-02-17

## Abstract (whitepaper-style)

This document specifies Obsidion’s “local provenance + enrollment” model for deciding which L2 notes
are **authoritative** (withdrawable/migratable) under the assumption that the current rollup could
suffer a catastrophic soundness bug. Compared to earlier proposals that (a) attempted to generate an
App Attest artifact for every note/nullifier transition and (b) relied on an offchain websocket
channel to deliver per-note attestations after inclusion metadata was known, v1 moves to a simpler
and more operationally controllable design: Apple attestation is verified **once** during onboarding
via an admin-gated L1 `enrollUser(...)`, which registers a `user_id` in both an onchain mapping and
a Merkle root (for snapshot migration); thereafter, all user actions are authorized using
**assertions only** (P-256/SHA-256) and a local ledger that credits value only when it has
verifiable provenance. Deposits become creditable only after the recipient app binds an assertion to
the claimed L2 note and an L1 deposit event (trusted RPC), and transfers become creditable only when
the recipient can join an incoming note to an encrypted onchain receipt log containing a sender
assertion and an enrollment check (trusted RPC). To make receipt binding deterministic without
waiting for inclusion-time identifiers, receipts are joined to notes via the **inner note hash**,
which requires a small fork to allow caller-provided note randomness so the sender can precompute
the note hash prior to emitting the receipt log. The net effect is that “toxic” notes created by
rogue clients under an L2 bug are spendable on L2 but not recognized as authoritative by Obsidion,
while L1 withdraw/migrate remain cheap (assertion + enrollment) and subject to admin
revocation/expiry/rotation controls.

> **Intent**: restart from scratch with updated assumptions (supersedes the earlier design sketches
> in `LOCAL_BALANCE_DB.md` and the older enrollment shape in `TOKEN_MIIGRATION.md`).
>
> **Core idea**:
>
> - **Do Apple attestation verification once** at onboarding (hidden from user), via an admin-gated
>   onchain enrollment.
> - After that, all flows use **App Attest assertions only** (P-256/SHA-256) + simple L1 registry
>   checks.
> - Incoming transfer credits are “authoritative” only if the recipient can join:
>   - an incoming note, and
>   - a matching sender receipt (assertion) delivered via encrypted private logs.

---

## 1. Goals / non-goals

### 1.1 Goals

- Maintain an on-device local ledger that computes:
  - **L2 spendable balance** (UX; mined view)
  - **L1-final (withdrawable / migratable) balance** (finality-disciplined view)
- Ensure local ledger **does not accept “toxic” credits** under a catastrophic L2 soundness bug:
  - authoritative credits must be tied to an **enrolled Obsidion device key**
  - credits must be verifiable using **assertion-only** checks (no certificate chains on clients)
- Make L1 `withdraw()` cheap:
  - portal checks assertion under a registered key
  - no per-withdraw Apple chain verification
- Make `migrate()` on L2 require only assertion verification + membership under a **snapshot root**.

### 1.2 Non-goals (v1)

- Multi-device sync / recovery
- Permissionless enrollment (admin-gated is fine in v1)
- Eliminating trusted-RPC assumptions (v1 accepts them for simple membership checks)
- Full reorg-proof, formally specified local rollback logic (we’ll outline a minimal strategy)

---

## 2. Updated baseline assumptions

### 2.1 App Attest usage (attestation once, assertion often)

- **Attestation**: verified onchain only during `enrollUser(...)` (admin-gated, hidden UX).
- **Assertion**: used for:
  - L1 withdrawals (onchain verification)
  - L2 migration authorization (verified in-circuit / onchain, depending on design)
  - L2 transfer receipts (recipient verifies locally; may call L1 portal `view` helpers)

### 2.2 Identity

We standardize on a single enrolled identifier:

- `p256_pubkey_bytes`: 65 bytes, X9.62 uncompressed (`0x04 || x32 || y32`).
- `p256_pubkey_hash_field`: a `Field` computed from `sha256(p256_pubkey_bytes)` using a
  **portal-canonical** bytes→field mapping (must be identical across TS/Noir/Solidity).
- `tpk_m`: Aztec master tagging public key (curve point).
- `tpk_m_hash`: Poseidon2 hash of `tpk_m.toFields()` where `is_infinite == 0` for valid pubkeys.
- `SEP_USER_ID: u32 = 0x55534552` ("USER")

**Enrolled user id**:

\[ \texttt{user_id} := \texttt{Poseidon2Sep}(\texttt{p256_pubkey_hash_field},\ \texttt{tpk_m_hash},\
\texttt{SEP_USER_ID}) \]

Rationale:

- `tpk_m` stays important because it binds the enrolled device key to the user’s stable Aztec
  identity material and lets us derive the correct recipient for `migrate()` even when Aztec
  addresses change across deployments.
- `user_id` is **not** “just a device id”; it is a binding between:
  - an enrolled Obsidion device key (`p256_pubkey_hash_field`), and
  - the user’s Aztec identity material (`tpk_m_hash`). This prevents mix-and-match attacks where an
    enrolled device key is paired with different Aztec key material.

---

## 3. L1 portal enrollment (source of truth)

### 3.1 Admin-gated enrollment API (v1)

`enrollUser(...)` is called by an admin/relayer during onboarding. It:

- verifies Apple App Attest **attestation** (both P-384 signature steps: root→intermediate
  P-384/SHA-384 and intermediate→attestation cert P-384/SHA-256, plus app id binding) via succinct
  proof(s) (Groth16)
- records the user as enrolled in two redundant forms:
  1. **Mapping**: `enrolled[user_id] = true`
  2. **Merkle accumulator root**: `enrolledRoot` updated to include leaf = `user_id`

We keep both because:

- **Withdraw / simple membership checks** can use the mapping (`isEnrolledUser(user_id)`).
- **Migrate on L2** needs a portable snapshot-friendly structure: a Merkle root `enrolledRoot_S`
  stored on the L2 bridge for epoch snapshot `S`.

### 3.2 Root update strategy

We assume root recomputation is done offchain by the admin/relayer, but we keep an onchain update
path as fallback.

Two acceptable designs (pick one and document in the portal contract):

- **Incremental-tree update (preferred)**:
  - portal stores an incremental Merkle tree (or an indexed Merkle tree)
  - `enrollUser` inserts a new leaf and updates the stored root onchain
- **Admin-proposed root update (fallback)**:
  - portal accepts `(newRoot, updateProof)` where `updateProof` convinces the contract the new root
    corresponds to adding `user_id` (exact proof format depends on the tree type)

### 3.3 L1 view helpers

The portal exposes:

- `isEnrolledUser(user_id) -> bool`
- `getEnrolledRoot() -> bytes32`

**Trusted-RPC note (v1)**: clients may call these as `eth_call`. Correctness depends on RPC
provider; apps should use trusted endpoints with failover.

### 3.4 Rotation, expiry, and revocation (recommended)

Because v1 amortizes Apple attestation verification into a one-time enrollment, the main residual
risk is:

- a device that becomes compromised/jailbroken **after** enrollment may still be able to generate
  new **assertions** under the previously enrolled Secure Enclave P-256 key.

Admin-managed enrollment gives us strong operational controls to reduce this risk:

- **Revocation**: ability to disable a specific enrollment immediately (`enrolled[user_id] = false`)
  when compromise is suspected.
- **Expiry**: store an `enrolled_until` timestamp/epoch for each `user_id` and require it to be
  unexpired for `withdraw` (and for “is enrolled?” checks used in receipt verification).
- **Rotation**: periodically require the app to generate a fresh App Attest keypair + attestation,
  then re-enroll it (new `user_id`) and disable the old one.

Operationally, rotation is best applied:

- on a cadence (e.g. every N days), and/or
- on risk triggers (OS version, device signals, abnormal withdrawal patterns), and/or
- on high-risk actions (raising limits / large withdrawals),

rather than “full attestation on every withdrawal”.

#### Identity implication: `user_id` changes on key rotation

In the current v1 definition:

\[ \texttt{user_id} := \texttt{Poseidon2Sep}(\texttt{p256_pubkey_hash_field},\ \texttt{tpk_m_hash},\
\texttt{SEP_USER_ID}) \]

…rotating the device P-256 key changes `p256_pubkey_hash_field`, hence produces a **new `user_id`**.

This is acceptable in v1, but the protocol/docs must be clear about what is “stable identity”:

- `tpk_m_hash` is the stable Aztec identity material (rollup-independent).
- `user_id` is a _device-key-bound enrollment identifier_ that may rotate over time.

If we later want multi-device support and/or seamless rotations without changing “who the user is”,
we can introduce a stable `account_id := tpk_m_hash` and treat `user_id`s as active device
enrollments under that account. (Out of scope for v1 implementation; document as a possible v2
upgrade.)

---

## 4. Assertion-only message formats

### 4.1 Canonical signing model

For all assertions:

- Sender constructs canonical bytes `M` (defined per operation).
- Sender computes:

\[ \texttt{clientDataHash} := \texttt{SHA256}(M) \]

- Sender requests an App Attest **assertion** over `clientDataHash`.
- Sender normalizes the ECDSA P-256 signature to raw 64-byte `r||s` for portability.

### 4.2 Domain separators

All payloads MUST be domain-separated to avoid cross-protocol replay. Each operation defines:

- a fixed ASCII tag (e.g. `"OBSIDION_TRANSFER_RECEIPT_V1"`)
- `chain_id`
- a contract address binding (L1 portal / L2 bridge / rollup version, as appropriate)

Exact byte encodings must be frozen and shared across TS/Noir/Solidity.

---

## 5. Transfer receipts (incoming credit gating)

### 5.0 Deposits: claimed notes must be locally “creditable” (v1)

L1 deposits are intended to feel like sending funds to an EOA (e.g. USDC), so we do **not** require
any App Attest material at **deposit time** on L1.

However, once a deposit is claimed onto L2 (e.g. via a `mint_to_private` / claim path), the
resulting L2 note must not automatically be treated as “authoritative/creditable” under a
catastrophic L2 soundness failure.

**v1 rule**: a deposit-derived L2 note becomes **creditable** only after the recipient app:

- verifies the corresponding **L1 deposit event** (via trusted RPC), and
- generates an **assertion** that binds to the claimed L2 note (at minimum its `note_hash_inner`) +
  the L1 deposit reference, and
- stores this as local provenance for that note (so it is included in authoritative balances).

This “starts provenance” for deposits without requiring full Apple attestation verification on the
client (enrollment already did that once).

#### Soundness-bug risk: attacker claims and redirects deposit

If the old rollup has a soundness bug, an attacker might be able to claim a deposit and redirect the
minted L2 note to an arbitrary recipient.

Mitigation and operational expectation in v1:

- **No incentive**: redirected/attacker-claimed notes are not creditable because the legitimate user
  will not generate a matching deposit-claim assertion for them.
- **Temporary loss model**: a soundness bug implies the rollup is compromised; we expect a new
  rollup
  - migration epoch soon. We may support a **special migration crediting mechanism** that re-credits
    users based on the L1 deposit event history (again via trusted RPC), even if the claimed balance
    was stolen/redirected on the old rollup. (Exact mechanism TBD.)

#### Soundness-bug risk: front-running L2 deposit claim

An attacker who observes a pending L1→L2 deposit message might try to **front-run** the legitimate
claim and redirect the minted note to themselves.

Why this is hard (even under a soundness bug):

- `consume_l1_to_l2_message` verifies a Merkle inclusion proof against the L1→L2 message tree and
  checks that the resulting nullifier has not been emitted. The nullifier is computed as:

  \[ \texttt{nullifier} = \texttt{Poseidon2}(\texttt{message\_hash},\ \texttt{secret}) \]

  where `message_hash` commits to `content_hash`, which in turn commits to `recipientHash`.
- In Obsidion’s current NO_SECRET design, `secret = 0` (publicly known), so the security of the
  content hash binding rests on the recipient’s Aztec address being unknown to the attacker. The
  Aztec address acts as a **weak secret** — see the hardening recommendation below.
- If the attacker does not know the recipient address, they cannot construct the correct
  `recipientHash`, and therefore cannot produce a matching `content_hash`. The claim will revert
  with a message hash mismatch.
- If the attacker somehow bypasses the Merkle inclusion check via a soundness bug and claims with a
  wrong content hash / different nullifier, the original message is **not consumed** — the
  legitimate user can still claim it later with the correct parameters.
- The attacker ends up with a note that is not creditable by any enrolled Obsidion user’s local DB
  (no legitimate user will produce a deposit-claim assertion for it).

**Conclusion**: front-running a deposit claim to redirect funds is not a practical attack vector
under the current design, even assuming a soundness bug that bypasses Merkle checks.

#### Soundness-bug risk: double-claiming L1 deposit (infinite claim)

A more concerning scenario is **double-claiming**: a single L1 deposit being consumed multiple times
on L2, producing duplicate notes.

How this could happen:

- Under a soundness bug, `consume_l1_to_l2_message` might be tricked into accepting a message while
  emitting a **different nullifier** than the canonical one. Since the nullifier set is what prevents
  double-consumption, emitting a non-canonical nullifier would allow the same message to be consumed
  again.
- However, the claim path (`claim_private`) includes a public execution phase
  (`consume_l1_to_l2_message` runs in public context for the sequencer to verify). The sequencer
  executes the public call and can observe whether the nullifier derivation is correct.
- Tricking the system into producing a wrong nullifier while still passing all checks therefore
  requires **sequencer collusion** (the sequencer would need to generate a proof for a state
  transition it knows is invalid).

**Threat model exclusion (v1)**: we explicitly exclude soundness-failure attack scenarios that
require sequencer collusion. If a sequencer participates in such an attack, it would be flagged as
malicious (public execution is observable), the chain would fork, and the sequencer would be
slashed/removed.

**Local DB defense (critical invariant)**: even if double-claiming somehow occurred, the local
ledger MUST NOT credit the same L1 deposit twice:

- The local DB MUST deduplicate deposit credits by a **unique L1 deposit event identifier**:
  `(l1_tx_hash, log_index)`.
- Multiple L2 notes referencing the same L1 deposit event are treated as a single credit; only the
  first verified binding is honored.
- This ensures that a malicious Obsidion user (or an attacker exploiting a bug) cannot inflate
  their authoritative balance by claiming the same deposit multiple times.

**Implementation requirement**: the `LedgerEntry` for deposits (§8.1) must store `(l1_tx_hash,
log_index)` and enforce uniqueness on this key. The deposit-claim assertion (§5.0) must bind to the
L1 deposit event identifier so the local DB can deduplicate deterministically.

#### Claim secret hardening: recipient address is a weak secret (v1 recommendation)

The current NO_SECRET design (`CONSTANT_SECRET = 0`) relies on the recipient’s Aztec address being
unknown to the attacker as the de facto “secret” that prevents front-running. While Aztec addresses
are not publicly broadcast, they are a **weak secret**:

- the address may leak through metadata, social channels, or application-level patterns
- in a multi-user scenario, an attacker who has previously interacted with the recipient may already
  know their address
- the address is deterministic from the user’s key material, so any key leak transitively leaks the
  address

**v1 recommendation**: re-introduce a proper claim secret to harden the deposit claim path:

- at deposit time (L1), the relayer/app computes a random `claim_secret` and stores
  `secret_hash = H(claim_secret)` in the L1→L2 message
- the `claim_secret` is shared only with the intended recipient (e.g. via encrypted channel or
  pre-shared during deposit initiation)
- at claim time (L2), the claimer must provide `claim_secret` to `consume_l1_to_l2_message`, which
  verifies `H(claim_secret) == secret_hash` from the message
- the nullifier then commits to the secret: `nullifier = H(message_hash, claim_secret)`, making it
  infeasible for anyone who doesn’t know the secret to produce the correct nullifier

This adds a proper cryptographic binding on top of the content-hash check, making front-running
infeasible regardless of address leakage. The local DB dedupe-by-L1-event-identifier invariant
remains the defense against double-claiming.

**Implementation note**: the claim secret can be derived deterministically from user key material +
deposit parameters (e.g. `claim_secret = H(user_secret_key, l1_tx_hash, log_index)`) so it does not
need to be stored separately — only the derivation path needs to be known.

#### Note on “attestation chain”

Some older discussions described “starting an attestation chain” at deposit claim time. In v1, the
local accounting DB does **not** need a literal chain structure. It can be a per-note provenance
mapping (e.g. `note_hash_inner -> { creditable: bool, proof_refs... }`) plus ledger entries.

### 5.1 What we’re protecting

Under an L2 soundness bug, an attacker may fabricate notes via rogue clients. We prevent such
“toxic” value from becoming authoritative by requiring, for incoming credits between Obsidion users:

- a matching incoming note **to the recipient**, and
- a sender-provided receipt containing an App Attest assertion under an **enrolled device key**.

### 5.2 Join key: inner note hash (v1)

We join receipts to incoming notes via the **inner note hash** (`noteHash`) available in PXE note
material.

Reference: `NoteDao` stores the inner hash and the randomness used in its preimage.

```35:61:/Users/jack-sw/codes/obsidion/aztec-packages/yarn-project/stdlib/src/note/note_dao.ts
// Computed values
/**
 * The inner hash (non-unique, non-siloed) of the note.
 */
public noteHash: Fr,
...
/**
 * The randomness injected to the note hash preimage.
 */
public randomness: Fr,
```

Implications:

- We do **not** need the final “unique/siloed” commitment to join.
- The receipt payload MUST include the inner note hash value that the recipient will observe.

### 5.3 Receipt payload (plaintext fields, v1)

The receipt payload is application-level plaintext that will be encrypted for the recipient and
transported via L2 private logs.

Minimal fields (v1):

- `note_hash_inner: Field` (join key; inner note hash of the recipient output note)
- `receipt_id: Field` (optional; explicit replay/dedupe key; see §5.6)
- `recipient_user_id: Field`
- `amount: u128`
- `sender_tpk_m_hash: Field`
- `sender_p256_pubkey_bytes: [u8; 65]`
- `assertion_auth_data: [u8; 37]` (App Attest / WebAuthn-style authenticator data)
- `assertion_sig_raw64: [u8; 64]` (P-256 signature `r||s`)

Why `sender_tpk_m_hash` (not raw `tpk_m`)?

- To recompute `sender_user_id`, the recipient only needs `tpk_m_hash`, not the full curve point.
- Keeping the raw curve point out of the receipt reduces payload size and avoids unnecessary
  structure/encoding choices.

approximately, this takes 310 bytes (assuming `receipt_id` is included).

### 5.4 What the assertion signs (canonical bytes, v1)

The sender’s assertion MUST bind at least:

- domain separator for transfer receipts
- `note_hash_inner` (join key)
- `recipient_user_id`
- `amount`
- sender identity material (`sender_tpk_m_hash`, `sender_p256_pubkey_bytes`)
- (optional) `receipt_id` (if used)

Suggested canonical byte encoding (v1 sketch; freeze once implemented):

```
M :=
  be32(domain_sep_transfer_receipt_v1)
  || be32(note_hash_inner)
  || be32(recipient_user_id)
  || u128be(amount)
  || be32(receipt_id)                 // optional; only if used
  || be32(sender_tpk_m_hash)
  || sender_p256_pubkey_bytes         // exactly 65 bytes
```

### 5.5 Recipient verification (credit rule)

Recipient credits an incoming transfer **only if**:

- **Note exists**: recipient has an incoming note whose inner hash equals `note_hash_inner` and
  whose note amount matches `amount`.
- **Receipt exists**: recipient can decrypt a private log receipt payload matching that
  `note_hash_inner`.
- **Enrollment**: derived `sender_user_id` is enrolled:
  - compute `sender_user_id` as in §2.2
  - call L1 portal `isEnrolledUser(sender_user_id)` via trusted RPC (v1)
- **Assertion validity**: verify the App Attest assertion under `sender_p256_pubkey_bytes` for the
  recomputed `clientDataHash = sha256(M)`.
- **Replay/dedupe**: see §5.6.

If any check fails, the note is treated as **non-authoritative** and excluded from the local
“authoritative” balance.

### 5.6 Replay / dedupe key choice

We have two reasonable dedupe strategies:

- **Dedupe on `note_hash_inner`**:
  - simplest when receipts bind to `note_hash_inner`
  - relies on note hash collision resistance (good in practice if randomness is strong)
- **Dedupe on explicit `receipt_id`**:
  - `receipt_id` is sender-chosen random `Field`
  - allows multiple receipts to refer to the same join key in the (unlikely) event of collisions or
    future protocol tweaks

Recommendation (v1): include `receipt_id` and dedupe on it, while still joining primarily by
`note_hash_inner`.

---

## 6. Transport: L2 encrypted private logs (same idea, updated payload)

We keep the “receipt is delivered via encrypted private logs” design:

- token transfer call emits an encrypted private log containing the receipt payload
- recipient scans/decrypts logs, joins by `note_hash_inner`, verifies, then credits

We are now **100% sure** we do NOT need to transport full Apple attestation material in receipts;
enrollment already verified it on L1. Receipts carry **assertion-only** material + sender pubkey
bytes.

Size note:

- `PRIVATE_LOG_SIZE_IN_FIELDS = 18` with ~14 plaintext fields capacity under conservative packing.
- the above payload is byte-heavy but should fit in one private log with careful byte→field packing.

### 6.1 How recipients find the receipt log for a discovered note (PXE paths)

PXE’s private log retrieval is **tag-based**, not “search the chain for arbitrary payload fields”.
Concretely:

- senders emit private logs with a _tag_ (first field), derived from a directional shared secret
  (sender → recipient) and a monotonically increasing index
- recipients sync tagged logs by scanning a window of possible indices per known (sender, recipient,
  contract) tuple

In `packages/pxe`, this is orchestrated by `PXEOracleInterface.syncTaggedLogs(...)`, which:

- enumerates recipient scopes (accounts)
- enumerates known senders from the tagging address book
- derives tags for a window of indices
- asks the node for logs by those tags
- stores the found logs for later processing

Operational join strategy for Obsidion receipts (recommended):

1. **Ingest notes**: read incoming notes from PXE; each incoming note has `noteHash` (inner hash) in
   `NoteDao`.
2. **Sync logs**: call the tagged-log sync path for the token contract + the relevant recipient
   scope(s).
3. **Decrypt + parse**: decrypt each receipt-log payload and parse the plaintext into a structured
   receipt object.
4. **Index receipts by join key**: store receipts keyed by `note_hash_inner` (and dedupe keyed by
   `receipt_id` if used).
5. **Join**: when a note is discovered, look up a matching receipt by `note_hash_inner`; only then
   perform enrollment + assertion verification and credit the note as authoritative.

Note:

- v1 assumes the recipient can only discover tagged logs for senders it knows about (address book
  model). If “receive from unknown sender” becomes a requirement, the tagging discovery layer will
  need an additional design (out of scope here).

---

## 7. Fork requirement: caller-provided note randomness (to precompute `note_hash_inner`)

### 7.1 Why we need a fork

Current `aztec-nr` note creation uses an internal oracle random value:

```46:56:/Users/jack-sw/codes/obsidion/aztec-packages/noir-projects/aztec-nr/aztec/src/note/lifecycle.nr
let randomness = unsafe { random() };
let note_hash = note.compute_note_hash(owner, storage_slot, randomness);
```

Because `random()` is an oracle call:

```1:10:/Users/jack-sw/codes/obsidion/aztec-packages/noir-projects/aztec-nr/aztec/src/oracle/random.nr
pub unconstrained fn random() -> Field {
    rand_oracle()
}
#[oracle(utilityGetRandomField)]
unconstrained fn rand_oracle() -> Field {}
```

…a sender cannot reliably precompute the resulting inner note hash to bind it into the receipt
assertion payload.

### 7.2 Forked API shape (v1 requirement)

We will fork `aztec-nr` internals (e.g. `lifecycle.nr` + `private_set.nr`) to support explicit
randomness:

- `create_note_with_randomness(context, owner, storage_slot, note, randomness) -> NoteMessage`
- `PrivateSet.insert_with_randomness(note, randomness) -> NoteMessage`

### 7.3 Randomness generation requirement

Randomness MUST be sampled from a CSPRNG with sufficient entropy. In PXE utility execution oracle,
the current implementation is:

```43:45:/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/pxe/src/contract_function_simulator/oracle/utility_execution_oracle.ts
public utilityGetRandomField(): Fr {
  return Fr.random();
}
```

We will use this (or an equivalent secure RNG) to generate note randomness.

Security note:

- poor randomness harms privacy (enables brute-force trial hashing of note preimages by third
  parties).

---

## 8. Local Ledger DB accounting rules (authoritative vs UX balances)

> **Caveat (v1)**: the high-level invariants are locked here, but the exact DB schema, state
> transitions, and the reconciliation/reorg strategy are still **TBD** and will be finalized once
> the end-to-end receipt + migration flows are implemented and tested against real PXE behavior.

### 8.1 Core stored facts (suggested)

Persist enough to recompute balances deterministically and explain decisions:

- `LedgerEntry`:
  - `entry_id`
  - `type` ∈ {deposit, transfer_in, transfer_out, withdraw_intent, withdraw_finalized, migrate}
  - `amount: u128`
  - `checkpoint_number` (or temporary `block_number` mapping)
  - `finality_status` ∈ {l2_mined, l1_final}
  - `tx_hash` (L2) and/or `(l1_tx_hash, log_index)` for deposits/withdraws
  - `l1_deposit_event_id: (l1_tx_hash, log_index)` — **unique key for deposit entries**; used to
    deduplicate deposit credits (see §5.0 double-claim analysis)
  - `counterparty_user_id` (for transfers)
  - `note_hash_inner` (for incoming/outgoing transfer tracking)
  - `receipt_id` (if used; dedupe key for transfer receipts)

Additionally store a receipt table keyed by `receipt_id` (or `note_hash_inner`) containing the
verified receipt payload and verification status.

**Deposit uniqueness invariant**: the local DB MUST enforce that at most **one** creditable
`LedgerEntry` of type `deposit` exists per unique `l1_deposit_event_id`. If a second L2 note is
observed referencing the same L1 deposit event (e.g. due to a double-claim bug), it is ignored for
authoritative balance purposes.

### 8.2 Derived balances

- **UX balance (L2 mined)**: includes mined effects (including outgoing transfers immediately).
- **Authoritative balance (L1 final)**: includes only entries that are L1-final under the chosen
  finality boundary.

### 8.2.1 Expanding balances (recommended set)

To avoid “toxic value laundering” under a soundness bug, the app should distinguish:

- **Spendable balance (UX / L2-mined)**:
  - what PXE says you can spend (sum of active notes)
- **Authoritative spendable balance**:
  - sum of _active notes_ that have a verified provenance:
    - L1 deposits, or
    - verified incoming receipts from enrolled senders
- **Authoritative final balance (withdrawable/migratable)**:
  - authoritative spendable balance filtered by finality (checkpoint ≤ boundary / proven prefix)

Sender-side policy for issuing receipts:

- when sending a transfer that emits an Obsidion receipt, the app MUST select inputs only from
  **authoritative** notes (otherwise an enrolled sender device could “bless” toxic funds and launder
  them to another user).

### 8.3 Credit acceptance policy (critical invariant)

Authoritative balance increases only due to:

- **L1 deposits** (verifiable L1 deposit event via trusted RPC + deposit-claim assertion),
  **deduplicated by `l1_deposit_event_id = (l1_tx_hash, log_index)`**
- **Authenticated incoming transfers** (receipt verified + sender enrolled + note join)

All other observed notes are excluded from authoritative crediting by default.

Deposit dedupe rule: even if multiple L2 notes can be linked to the same L1 deposit event (e.g. via
a double-claim under a soundness bug), only the **first** verified deposit-claim binding is honored.
Subsequent claims against the same `l1_deposit_event_id` are silently dropped from authoritative
accounting.

---

## 9. Withdraw + migrate overview (v1)

### 9.1 Withdraw (L1)

Portal verifies:

- `user_id` is enrolled (`enrolled[user_id]`)
- assertion under the enrolled key over canonical withdraw payload
- replay protection (nonce / request id)
- local-ledger constraints encoded in the withdraw payload (finality binding, etc.)

### 9.2 Migrate (L2)

L2 bridge stores:

- `snapshot_checkpoint = S`
- `enrolledRoot_S` copied from L1 portal at snapshot time (via admin update, storage proof, or other
  mechanism)

Migration call verifies:

- assertion binds to `(user_id, expected_recipient derived from tpk_m, amount, S, domain)`
- membership under `enrolledRoot_S` (Merkle inclusion) for `user_id`

---

## 10. Open questions / to lock next

- **Canonical bytes**: finalize exact encodings and separators for all payloads.
- **Enrollment leaf format**: leaf = `user_id` (current plan). Decide tree type + update proof
  strategy.
- **Receipt size + packing**: finalize byte→field packing helper shared across sender/recipient.
- **Finality tagging**: decide checkpoint source-of-truth and reorg rollback strategy for the local
  DB.
- **Migration: deposit crediting**: finalize how L1 deposits are credited for migration snapshots:
  - claimed deposits (normal path)
  - unclaimed/stolen deposits (e.g. deposit event exists but L2 claim was stolen/redirected under a
    soundness bug)
- **Enrollment root persistence**: define DB strategy for enrollment Merkle tree/root history (e.g.
  onchain state + local cache + Pinata/IPFS as a backup availability layer for historical roots /
  tree snapshots).
