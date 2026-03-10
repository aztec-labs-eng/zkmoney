# Paylink → Attested Ledger Provenance (Log-Based Receipts)

Last updated: 2026-03-10

> **Scope**: How to make notes produced by paylink interactions **authoritative** in the Attested Ledger,
> **without relying on the paylink link blob** (i.e. receipts are recoverable from chain after a full
> reload / link server outage).
>
> **Primary reference**: `LOCAL_LEDGER_V3.md` (receipt + sender-change events, `noteHashInner` keying,
> reorg behavior).

---

## TL;DR

Paylinks need **chain-recoverable provenance** so a wallet can rebuild “authoritative balance” after a
full Attested Ledger wipe or paylink backend outage. The key constraint is that paylink escrows are
**bearer-readable**: anyone with the link secret can locate the paylink instance and decrypt escrow-
delivered logs/ciphertexts. Therefore, anything emitted “to the escrow” is not sufficient to decide
who may credit value; it can only be used as a **funding anchor** that proves a paylink was funded by
an enrolled Obsidion depositor (and, for L1-backed creates, tied to a specific L1 deposit message).

To safely credit claim/refund outputs, the claim/refund operation must produce its own **receipt**
binding: (1) the specific payout output note (or L2→L1 exit intent), (2) the paylink instance, and
(3) the funding anchor. The receipt should be signed by the **claimer/refunder’s enrolled device key**
so “creditability” is tied to an Obsidion client, not merely possession of a link. With this chain,
Attested Ledger can treat paylink claim-to-L2 like a normal incoming transfer keyed by `noteHashInner`,
and treat claim-to-L1 as an authoritative “exit intent” record that later finalizes on L1 via the
Outbox/portal flow.

---

## Table of contents

- [1. Goal and non-goals](#1-goal-and-non-goals)
- [2. Background: what “authoritative” means (Attested Ledger v3)](#2-background-what-authoritative-means-attested-ledger-v3)
- [3. Paylink-specific constraints](#3-paylink-specific-constraints)
  - [3.0 Key assumption: escrow-delivered logs are bearer-readable](#30-key-assumption-escrow-delivered-logs-are-bearer-readable)
  - [3.1 L1-backed paylinks (UX)](#31-l1-backed-paylinks-ux)
- [4. Design summary (Path B): paylink contracts emit recoverable receipts](#4-design-summary-path-b-paylink-contracts-emit-recoverable-receipts)
- [5. Contract structure (as implemented)](#5-contract-structure-as-implemented)
  - [5.1 Funding: `deposit_l2()` / `deposit_l1()`](#51-funding-deposit_l2--deposit_l1)
  - [5.2 Claim/refund to L2](#52-claimrefund-to-l2)
  - [5.3 Claim/refund to L1](#53-claimrefund-to-l1)
- [6. Receipt payloads (what must be signed)](#6-receipt-payloads-what-must-be-signed)
  - [6.1 Funding receipt payload (`deposit_l2` / `deposit_l1`)](#61-funding-receipt-payload-deposit_l2--deposit_l1)
  - [6.2 Change receipt payload (deposit, depositor-side)](#62-change-receipt-payload-deposit-depositor-side)
  - [6.3 Claim/refund receipt payload (to L2)](#63-claimrefund-receipt-payload-to-l2)
  - [6.4 Claim/refund receipt payload (to L1)](#64-claimrefund-receipt-payload-to-l1)
- [7. Event shapes (encrypted private events)](#7-event-shapes-encrypted-private-events)
  - [7.1 Depositor-visible funding event](#71-depositor-visible-funding-event)
  - [7.2 Sender change event (depositor-visible)](#72-sender-change-event-depositor-visible)
  - [7.3 Claim/refund-to-L2 event (claimer-visible)](#73-claimrefund-to-l2-event-claimer-visible)
  - [7.4 Claim/refund-to-L1 event (caller-visible)](#74-claimrefund-to-l1-event-caller-visible)
- [8. Attested Ledger accounting rules (by flow)](#8-local-ledger-accounting-rules-by-flow)
  - [8.1 Paylink create (L2 native): `deposit_l2()`](#81-paylink-create-l2-native-deposit_l2)
  - [8.2 Paylink create (L1→L2 message): `deposit_l1()`](#82-paylink-create-l1l2-message-deposit_l1)
  - [8.3 Paylink claim/refund to L2: caller receives an incoming note](#83-paylink-claimrefund-to-l2-caller-receives-an-incoming-note)
  - [8.4 Paylink claim/refund to L1: caller initiates an L2→L1 exit](#84-paylink-claimrefund-to-l1-caller-initiates-an-l21-exit)
- [9. Differentiating claim-to-L1 vs claim-to-L2](#9-differentiating-claim-to-l1-vs-claim-to-l2)
- [10. “Self-relay-and-deposit-to-paylink”: how a user can do it](#10-self-relay-and-deposit-to-paylink-how-a-user-can-do-it)
- [11. Attack analysis (what can go wrong, and what the rules prevent)](#11-attack-analysis-what-can-go-wrong-and-what-the-rules-prevent)
- [12. Feasibility notes and potential problems](#12-feasibility-notes-and-potential-problems)
- [13. Migration tie-in (why depositor-visible logs matter)](#13-migration-tie-in-why-depositor-visible-logs-matter)
- [14. Open questions (to resolve before implementation)](#14-open-questions-to-resolve-before-implementation)

## 1. Goal and non-goals

- **Goal**: Any value that a user should be able to withdraw/migrate must be backed by a provenance
  artifact that survives:
  - full Attested Ledger wipe
  - full PXE resync
  - paylink backend (link storage) outage
- **Goal**: Paylink lifecycle should be representable as Attested Ledger accounting:
  - `deposit_l2()` / `deposit_l1()` (fund escrow) is an **outgoing** authoritative flow for depositor
  - `claim_l2()` / `claim_l1()` is an **incoming** authoritative flow for claimant (to L2 or to L1)
  - `refund_pre_claim_l2()` / `refund_post_claim_l2()` / `refund_*_l1()` is an **incoming** authoritative flow for depositor (to L2 or to L1)
- **Non-goal**: Preserve “existing links keep working across rollup migration”. `PAYLINK_MIGRATION.md`
  argues this is infeasible under the soundness-bug threat model.

---

## 2. Background: what “authoritative” means (Attested Ledger v3)

From `LOCAL_LEDGER_V3.md`, the Attested Ledger:

- keys annotations by **`noteHashInner`** (reorg-stable)
- treats notes as authoritative when there is a matching **signed receipt** (or deposit provenance)
- rehydrates sender change notes from **`SenderChangeEvent`** (not from local-only records)

The “normal transfer” reference artifacts are:

- **Recipient provenance**: `ReceiptEvent` (encrypted to recipient, verified by ECDSA P-256)
- **Sender change provenance**: `SenderChangeEvent` (encrypted to sender; used to locate + annotate change)

This doc extends that model to paylinks.

---

## 3. Paylink-specific constraints

Paylinks differ from normal peer-to-peer transfers:

- The escrow recipient at funding time is a **contract address**, not the final human recipient.
- The final recipient is unknown at funding time for “send-to-unknown” flavors (email, twitter).
- Link payloads are an off-chain dependency (backend + delivery channel); we want to avoid needing them
  for provenance recovery.
- Paylink lifecycle has two payout modes:
  - **claim/refund to L2**: produces an incoming note to an Aztec address (typical Attested Ledger case)
  - **claim/refund to L1**: burns on L2 and emits an L2→L1 message (no incoming L2 note)

### 3.0 Key assumption: escrow-delivered logs are bearer-readable

For paylinks, assume the link secret is powerful enough that **anyone who knows the link** can:

- locate the paylink instance on-chain, and
- decrypt paylink/escrow-delivered ciphertext/logs/events (directly or via `process_message`)

This implies:

- Any receipt/log delivered “to the escrow contract” should be treated as **bearer-visible**.
- Therefore, escrow-delivered receipts are **not sufficient** to decide *who* is allowed to credit an
  incoming payout as authoritative; they can only serve as a **funding anchor** (“this paylink was
  funded by an Obsidion-enrolled depositor for amount A”).

### 3.1 L1-backed paylinks (UX)

Some paylink flows are intended to mirror the “one-action deposit” UX from `docs/bridge/README.md`:

- **Create (L1→L2)**: an L1 deposit produces an L1→L2 message; `claim_private` on the token bridge
  triggers the paylink `deposit_l1()` initializer on L2 (done by relayer by default, but self-executable by a user).
- **Claim/refund to L1 (L2→L1)**: the App Clip triggers `exit_to_l1_private` (burn + L2→L1 message),
  and later finalizes on L1 by consuming the Outbox message via the portal.

This doc’s provenance rules are written to support those paths without relying on link-server state.

---

## 4. Design summary (Path B): paylink contracts emit recoverable receipts

### 4.1 Principle

Every paylink flow that changes a user’s authoritative balance must produce one of:

- **an on-chain encrypted event** containing a **verifiable P-256 signature** binding the operation, or
- **a cross-chain anchor** (L1 event/message/outbox proof) that can be used like deposit provenance.

### 4.2 Two receipt families for paylinks

Paylinks need two “receipt families” that mirror normal transfers but cover escrow semantics:

- **A. Funding receipts (depositor-side)**: emitted during `deposit_l2()` / `deposit_l1()`.
  - Used to reconstruct the depositor’s historical paylink funding outflows without link blobs.
  - Also used for paylink migration accounting (“unclaimed at S”).
- **B. Payout receipts (claimer/refunder-side)**: emitted during `claim_l2()` / `claim_l1()` / `refund_*()`.
  - Used to make the claimant/refunder’s received value authoritative (to L2) or to mark an L1-exit
    intent authoritative (to L1).

### 4.3 Visual: provenance chain

```mermaid
flowchart TD
  A[Depositor funds paylink escrow] --> B[Funding anchor exists on-chain]
  B --> C{Payout destination?}
  C -->|to L2| D[Claim/refund produces output note]
  C -->|to L1| E[Claim/refund produces L2 to L1 message]

  D --> F[Claimer receipt binds output noteHashInner, paylink address, funding anchor]
  E --> G[Exit receipt binds L2 to L1 content and nonce, paylink address, funding anchor]

  F --> H[Attested Ledger: credit note as authoritative]
  G --> I[Attested Ledger: record authoritative exit intent, finalize on L1 later]
```

---

## 5. Contract structure (as implemented)

The paylink contract (`PaylinkEmail`) uses a `PaylinkNote` stored as `SinglePrivateImmutable`:

```noir
struct PaylinkNote {
    hash: Field,         // commitment (email hash, zkpassport hash, etc.)
    sender_hash: Field,  // Poseidon2(sender_address) — for refund authorization
    data: Field,         // packed: amount (u128) | from_claimable (u64) | until_claimable (u64)
}
```

Shared logic lives in the `paylink_note` lib (used by all flavors: email, twitter, zkpassport).
`_get_note()` reads the note and pushes a nullifier to prevent replay (one claim/refund per paylink).

### 5.1 Funding: `deposit_l2()` / `deposit_l1()`

**`deposit_l2(amount, emailhash, from_claimable, until_claimable)`** (initializer):

- `sender = msg_sender()`, `sender_hash = Poseidon2(sender)`
- packs amount + timestamps into `PaylinkNote.data`
- stores the note as `SinglePrivateImmutable` (delivered `OFFCHAIN`)
- calls `Token::transfer_private_to_private(sender, self.address, amount, 0)` to fund the escrow

**`deposit_l1(amount, emailhash, from_claimable, until_claimable, sender_hash)`** (initializer):

- `sender_hash` is a constructor arg (constrained since this is an initializer)
- stores the note (delivered `ONCHAIN_CONSTRAINED`)
- reads `(derivation_index, message_leaf_index)` from capsule at `L1_DEPOSIT_CAPSULE_SLOT`
- calls `TokenBridge::claim_private(self.address, amount, derivation_index, message_leaf_index)`

**Receipt delivery problem** (unchanged from prior analysis): a naive
`transfer_private_to_private(sender, escrow, ...)` delivers `ReceiptEvent` to the escrow, not the
depositor. Two workable patterns:

- **Pattern 1 (token-level extension)**: token transfer accepts an explicit `receipt_recipient`:
  - tokens go to `escrow`
  - `ReceiptEvent` goes to `depositor` (and `SenderChangeEvent` goes to `depositor` as usual)
- **Pattern 2 (paylink-level re-emit)**: paylink re-emits a copy of the receipt to depositor
  - requires the paylink to have access to the same receipt bytes the token consumed

This doc assumes **Pattern 1** (cleanest for “log-based recovery” with minimal duplication).

> **Current state**: `deposit_l2` passes `note_randomness = 0` and uses Wonderland `Token`, not
> ObsidionToken. Switching to ObsidionToken with caller-provided randomness + capsule is a
> prerequisite for receipt/provenance support.

### 5.2 Claim/refund to L2

**`claim_l2(jwt: JWTInput)`**:

- `sender = msg_sender()` (claimer is the caller, not a constructor arg)
- verifies JWT, extracts `pre_email_hash`
- calls `execute_claim_l2(sender, self.address, storage_slot, pre_email_hash, context)` which:
  - reads + nullifies the `PaylinkNote`
  - enforces claim window: `from_claimable <= now <= until_claimable`
  - asserts `note.hash == commitment_hash`
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
- verifies `aud_hash` and `jwk_id` against `EmailRegistry`

**`refund_pre_claim_l2()` / `refund_post_claim_l2()`**:

- `sender = msg_sender()` (refunder must be the original depositor)
- calls `execute_refund_l2(sender, self.address, storage_slot, context)` which:
  - reads + nullifies the `PaylinkNote`
  - asserts `Poseidon2(sender) == note.sender_hash` (refund authorization)
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
  - returns `(from_claimable, until_claimable)`
- `refund_pre_claim` enforces `now < from_claimable` (before claim window opens)
- `refund_post_claim` enforces `now > until_claimable` (after claim window closes)

**Receipt needs**: same as prior analysis — escrow transfers to claimer/refunder via ObsidionToken,
`ReceiptEvent` delivered to the recipient (`sender` / claimer). Because escrow-delivered logs are
bearer-readable (Section 3.0), the claim/refund operation must produce its own receipt binding:
payout output note → paylink instance → funding anchor (Section 8.3).

> **Current state**: all L2 claim/refund paths pass `note_randomness = 0` and use Wonderland `Token`.

### 5.3 Claim/refund to L1

**`claim_l1(jwt: JWTInput, l1_recipient: EthAddress)`**:

- verifies JWT + email registry (same as `claim_l2`)
- calls `execute_claim_l1(self.address, storage_slot, pre_email_hash, l1_recipient, context)` which:
  - reads + nullifies the `PaylinkNote`
  - enforces claim window + commitment hash check
  - calls `TokenBridge::exit_to_l1_private(l1_recipient, amount, 0)`
- **no incoming L2 note** for the claimant

**`refund_pre_claim_l1(l1_recipient) / refund_post_claim_l1(l1_recipient)`**:

- calls `execute_refund_l1(storage_slot, l1_recipient, context)` which:
  - asserts `Poseidon2(l1_recipient) == note.sender_hash`
  - calls `TokenBridge::exit_to_l1_private(l1_recipient, amount, 0)`
- timestamp gating same as L2 refund variants

**Authwit**: The contract exposes `verify_private_authwit(inner_hash)` which validates that the
`inner_hash` matches a `burn_private` call from the token bridge for the escrowed amount. This is
how the escrow authorizes the bridge to burn its tokens during L1 exit.

**Exit receipt**: an “exit receipt” event encrypted to the caller is needed, binding:

- paylink instance identity (contract address)
- amount
- L1 recipient address
- bridge/portal identifiers (or at least the content hash inputs)
- signed by the enrolled device key

This is analogous to an “authoritative withdraw intent” record in the attested ledger.

---

## 6. Receipt payloads (what must be signed)

This section defines *what to bind*, not the final byte layout. Byte layout should follow the same
discipline as `LOCAL_LEDGER_V3.md` receipts:

- **domain separator**
- fixed-width big-endian encodings
- include `l1_block_number` (TOCTOU anchor) where enrollment checks matter

### 6.1 Funding receipt payload (`deposit_l2` / `deposit_l1`)

**Purpose**: prove “an enrolled Obsidion device authorized funding this specific paylink escrow”.

Bind at least:

- **paylink instance address** (AztecAddress)
- **token address** (AztecAddress)
- **amount** (u128)
- **flavor commitment hash** (Field) — `emailhash` in the email flavor
- **escrow token note binding**: `escrow_token_note_hash_inner` (preferred) or `(escrow_owner, slot, randomness)`
- **l1_block_number** (u64) (optional but recommended)
- **sender identity binding**:
  - `sender_tpk_m_hash`
  - `sender_key_hash` (or allow recompute from pubkey)
  - note: for `deposit_l2`, `sender = msg_sender()`; for `deposit_l1`, `sender_hash` is a
    constructor arg (constrained as initializer arg, but no `msg_sender()` available since
    the caller is typically a relayer)

If `deposit_l1` is used (L1→L2 bridge claim), additionally bind the L1 deposit anchor:

- `l1_message_key` + `l1_message_leaf_index` (or the L1 tx hash + portal address), so a custom client
  cannot fabricate a “funding receipt” without a corresponding L1 deposit.
- Note: `deposit_l1` reads `(derivation_index, message_leaf_index)` from a capsule; these values are
  validated by the bridge's L1 message consumption, not by the paylink contract itself.

### 6.2 Change receipt payload (deposit, depositor-side)

Reuse the existing sender-change model:

- event is encrypted to depositor
- attested ledger locates the depositor change note by `(txHash, noteRandomness)`
- conservation audit closes the “inflated change” hole

Key difference vs normal transfers: the “recipient note hash inner” in the sender-change payload is
the escrow’s recipient note hash, not a human recipient’s note hash. That’s fine: it’s just a stable
join key within the tx.

### 6.3 Claim/refund receipt payload (to L2)

**Purpose**: make the claimant/refunder’s incoming L2 note authoritative without relying on link data.

Bind at least:

- **paylink instance address**
- **token address**
- **amount**
- **recipient token note binding**: `recipient_token_note_hash_inner` (preferred) or `(recipient, slot, randomness)`
- **claim/refund type** (domain separator is usually sufficient)
- **l1_block_number** (optional but recommended for enrollment TOCTOU)
- **funding anchor** (required):
  - either `escrow_token_note_hash_inner` from funding time, or
  - for L1-backed create, `(l1_message_key, l1_message_leaf_index)` (or equivalent)
- **claim proof context hash** (optional; flavor-specific)

**Signer**: For paylinks, prefer the receipt to be signed by the **claimer/refunder’s enrolled device
key**, not by the escrow. Rationale:

- escrow-delivered artifacts are bearer-readable (Section 3.0), so the creditability decision should
  be tied to the claimant/refunder’s enrolled key (Obsidion client provenance), and
- the receipt then becomes the analogue of a transfer receipt: “an enrolled Obsidion client asserts
  that this specific payout output is creditable”.

### 6.4 Claim/refund receipt payload (to L1)

**Purpose**: make an L2→L1 payout authoritative even though there is no incoming L2 note.

Bind at least:

- **paylink instance address**
- **token address**
- **amount**
- **L1 recipient address** (EthAddress)
- **bridge/portal binding**:
  - either the full L2→L1 content hash preimage inputs, or
  - `(portal_eth_address, chain_id, function selector, amount, recipient)` if that’s what the bridge uses
- **exit intent nonce** (recommended to avoid replay/multi-send ambiguity)

The Attested Ledger should treat this as an **authoritative “exit intent”** record. Finality is still
gated by the eventual L1 withdrawal (Outbox proof + portal withdrawal), just like any other exit.

---

## 7. Event shapes (encrypted private events)

This doc uses “ReceiptEvent” and “SenderChangeEvent” as names to connect to `LOCAL_LEDGER_V3.md`, but
paylinks may need additional structs for clarity.

### 7.1 Depositor-visible funding event

**Goal**: after a full reload, the depositor can scan their private events and recover:

- “I funded paylink P with amount A”
- the corresponding `noteRandomness` (for locating/annotating change notes)
- the signed receipt blob (for verification)
- (if L1-backed create) the L1 anchor needed to prevent “inflated L2-only funding” from being treated as authoritative

Minimum fields:

- **paylink address**
- **amount**
- **noteRandomness** (so sender-side change can be located)
- **sender identity fields** (tpk/key hash)
- **crypto blob** (pubkey + sig, like `LOCAL_LEDGER_V3.md`)
- **L1 anchor** (when applicable): `messageKey + leafIndex` or equivalent

### 7.2 Sender change event (depositor-visible)

Reuse the existing `SenderChangeEvent` flow:

- event encrypted to depositor
- locate change note by `(txHash, noteRandomness)`
- conservation audit checks that the paylink funding amount + change matches spent inputs

### 7.3 Claim/refund-to-L2 event (claimer-visible)

Use `ReceiptEvent`-style event encrypted to the claimant/refunder, keyed by `noteHashInner`, so it can
slot into the existing `markNoteAuthoritativeByReceipt` path with minimal changes.

The key additional field vs normal transfers is the **funding anchor** (Section 6.3) so the wallet
can prove the payout originates from a specific funded paylink instance, rather than treating “any
receipt for amount X” as sufficient.

### 7.4 Claim/refund-to-L1 event (caller-visible)

New event type (conceptually “ExitReceiptEvent”), encrypted to the caller, that binds to the L2→L1
message content. The Attested Ledger stores this as an “authoritative exit intent”.

---

## 8. Attested Ledger accounting rules (by flow)

### Visual: paylink create → claim/refund flows

```mermaid
sequenceDiagram
  participant D as Depositor wallet
  participant P as PaylinkEmail escrow
  participant T as ObsidionToken
  participant B as TokenBridge
  participant ER as EmailRegistry
  participant C as Claimer
  participant LDB as AttestedLedger

  Note over D: deposit_l2(amount, emailhash, from_claimable, until_claimable)
  D->>P: deposit_l2(...)
  P->>P: store PaylinkNote(emailhash, sender_hash, packed_data)
  P->>T: transfer_private_to_private(D, P, amount, noteRandomness, capsule)
  T->>D: deliver SenderChangeEvent (to depositor)
  D->>LDB: record paylink_fund + annotate change note

  Note over D: deposit_l1(amount, emailhash, from_claimable, until_claimable, sender_hash)
  D->>P: deposit_l1(...) [called by relayer or self]
  P->>P: store PaylinkNote, read L1 capsule (derivation_index, message_leaf_index)
  P->>B: claim_private(P, amount, derivation_index, message_leaf_index)

  Note over C: claim_l2(jwt)
  C->>P: claim_l2(jwt)
  P->>P: verify JWT, extract pre_email_hash
  P->>P: _get_note() + nullify, enforce claim window, assert hash match
  P->>T: transfer_private_to_private(P, C, amount, noteRandomness, capsule)
  T->>C: deliver ReceiptEvent (claimer-visible)
  P->>ER: assert_aud_and_jwk_id(aud_hash, jwk_id)
  C->>LDB: verify receipt + verify funding anchor + annotate note authoritative

  Note over C: claim_l1(jwt, l1_recipient)
  C->>P: claim_l1(jwt, l1_recipient)
  P->>P: verify JWT, _get_note() + nullify, enforce claim window
  P->>B: exit_to_l1_private(l1_recipient, amount, 0)
  P->>C: deliver ExitReceiptEvent (claimer-visible)
  C->>LDB: store authoritative exit intent (finalize later on L1)

  Note over D: refund_post_claim_l2() [after claim window expires]
  D->>P: refund_post_claim_l2()
  P->>P: _get_note() + nullify, assert sender_hash match, enforce now > until_claimable
  P->>T: transfer_private_to_private(P, D, amount, noteRandomness, capsule)
  T->>D: deliver ReceiptEvent (refunder-visible)
  D->>LDB: verify receipt + annotate note authoritative
```

### 8.1 Paylink create (L2 native): `deposit_l2()`

**What happens on-chain**:

- depositor calls `deposit_l2(amount, emailhash, from_claimable, until_claimable)`
- `PaylinkNote { hash: emailhash, sender_hash: Poseidon2(msg_sender()), data: packed }` is stored
- depositor’s tokens are transferred to escrow via `transfer_private_to_private`
- depositor spends notes, escrow receives a note, depositor may receive a change note
- depositor receives encrypted events:
  - funding receipt (paylink + amount + randomness + sig)
  - sender change event (if change > 0)

**Attested Ledger actions (depositor)**:

- **Record paylink funding outflow** as an authoritative ledger entry (the funding receipt is the
  provenance artifact).
- **Annotate depositor change note** via sender-change event + conservation audit (`change_derived`).

Important: the escrow’s received note is not in the depositor’s PXE; the depositor does not annotate
it. Instead, the depositor’s authoritative balance impact is represented by:

- the fact that their authoritative notes were spent in the funding tx, and
- the authoritative change note (if any) being credited back.

### 8.2 Paylink create (L1→L2 message): `deposit_l1()`

**What happens on-chain**:

- relayer (or user) calls `deposit_l1(amount, emailhash, from_claimable, until_claimable, sender_hash)`
- `PaylinkNote` is stored (delivered `ONCHAIN_CONSTRAINED` since no `msg_sender()` to encrypt to)
- capsule provides `(derivation_index, message_leaf_index)` at `L1_DEPOSIT_CAPSULE_SLOT`
- calls `TokenBridge::claim_private(escrow, amount, derivation_index, message_leaf_index)` which
  consumes the L1→L2 message and mints tokens to the escrow

**Threat**: a custom client can mint/fund the escrow on L2 without any L1 deposit (“inflated paylink
funding”), and the depositor-visible funding log alone would be insufficient if the depositor key is
compromised or if the receipt model is bypassed.

**Rule**: when paylink funding is intended to be L1-backed, the Attested Ledger must require an L1 anchor:

- funding receipt must bind to `(messageKey, messageLeafIndex)` (or equivalent)
- Attested Ledger rehydrates a `DepositRecord`-like object and only treats the paylink fund as
  authoritative if the corresponding L1 event exists

This mirrors how L1→L2 deposits are treated in `LOCAL_LEDGER_V3.md`.

**Note on `sender_hash`**: since `deposit_l1` is called by a relayer, there is no `msg_sender()`
representing the depositor. `sender_hash` is passed as a constructor arg and is constrained (as an
initializer arg) but ultimately comes from the relayer. The L1 anchor is the real trust root here —
the L1 deposit event binds the depositor's identity.

### 8.3 Paylink claim/refund to L2: caller receives an incoming note

**What happens on-chain**:

- **Claim**: `claim_l2(jwt)` — verifies JWT, enforces claim window (`from_claimable <= now <= until_claimable`),
  asserts `note.hash == pre_email_hash`, transfers escrow → `msg_sender()` via token, verifies
  `aud_hash` + `jwk_id` against EmailRegistry.
- **Refund**: `refund_pre_claim_l2()` (before window) or `refund_post_claim_l2()` (after window) —
  asserts `Poseidon2(msg_sender()) == note.sender_hash`, transfers escrow → `msg_sender()` via token.
- In both cases, `_get_note()` pushes a nullifier preventing replay.
- Recipient (`msg_sender()`) receives:
  - the token note
  - an encrypted receipt event (once ObsidionToken is used)

**Attested Ledger actions (claimer/refunder)**:

- treat it like a normal incoming transfer:
  - pair by `noteHashInner`
  - verify signature
  - annotate note as authoritative (`provenanceType = "receipt"`)

**Additional rule (paylinks)**: require that the claim/refund receipt binds to a **funding anchor**
and verify that the anchor exists:

- if anchor is `escrow_token_note_hash_inner`: verify the depositor funding receipt exists and matches
  the paylink instance + amount
- if anchor is `(l1_message_key, l1_message_leaf_index)`: verify the corresponding L1 deposit exists
  (DepositRecord-like check)

### 8.4 Paylink claim/refund to L1: caller initiates an L2→L1 exit

**What happens on-chain**:

- **Claim**: `claim_l1(jwt, l1_recipient)` — verifies JWT + claim window + hash match (same as L2),
  then calls `TokenBridge::exit_to_l1_private(l1_recipient, amount, 0)`.
- **Refund**: `refund_pre_claim_l1(l1_recipient)` / `refund_post_claim_l1(l1_recipient)` —
  asserts `Poseidon2(l1_recipient) == note.sender_hash`, then calls bridge exit.
  Note: L1 refund uses `l1_recipient` (not `msg_sender()`) for sender_hash verification.
- The bridge burns tokens on L2 and emits an L2→L1 message. The paylink authorizes the burn via
  `verify_private_authwit` (validates `inner_hash` matches `burn_private(escrow, amount, 0)`).
- **No incoming L2 note** for the caller.

**Attested Ledger actions (caller)**:

- store an **authoritative exit intent record** keyed by something stable:
  - `(paylinkAddress, exitIntentNonce)` or
  - `(contentHash, amount, recipientL1)` if that’s uniquely reconstructible
- later, when the portal withdrawal is observed on L1, mark it finalized (this is analogous to the
  “withdraw lifecycle” gap listed in `LOCAL_LEDGER_V3.md`)

---

## 9. Differentiating claim-to-L1 vs claim-to-L2

You do not need to “trust” the client’s label.

- **Claim-to-L2** necessarily results in an **incoming L2 note** for the caller and a receipt keyed by
  `noteHashInner`.
- **Claim-to-L1** necessarily results in **no incoming L2 note** and an **L2→L1 message** (plus an exit
  receipt event).

A custom client can call either function, but:

- they cannot fabricate the *missing artifact* (no note for claim-to-L1; no outbox message for claim-to-L2)
- Attested Ledger can classify based on observed facts.

```mermaid
flowchart TD
  A[Observed paylink interaction] --> B{Incoming L2 note owned by user?}
  B -->|Yes| C[Classify as claim/refund-to-L2]
  B -->|No| D{Has ExitReceiptEvent and L2 to L1 message intent?}
  D -->|Yes| E[Classify as claim/refund-to-L1]
  D -->|No| F[Not creditable / incomplete evidence]
```

---

## 10. “Self-relay-and-deposit-to-paylink”: how a user can do it

Even if the default UX is “relayer does it”, a user can self-perform the flow in the same spirit as
the bridge design in `docs/bridge/README.md`:

- **L1 step**: submit the L1 deposit transaction that creates the L1→L2 message whose content hash
  commits to the paylink `deposit_l1` call parameters (paylink address, amount, etc.).
- **Wait**: until the message is consumable on L2.
- **L2 step**: call `deposit_l1(...)` yourself with a capsule containing `(derivation_index, message_leaf_index)`,
  which internally calls `TokenBridge::claim_private(...)` to consume the L1 message and fund the escrow.

Operationally, “self-relay” just means: you run the same steps the relayer would run, but you
provide the transaction submission and message-leaf-index lookup yourself.

---

## 11. Attack analysis (what can go wrong, and what the rules prevent)

### 11.1 Inflate paylink funding on L2

- **Attack**: attacker funds paylink escrow on L2 with an inflated amount and tries to convince the
  wallet to treat downstream claims as authoritative.
- **Mitigation**:
  - claim-to-L2 only becomes authoritative for the claimant if there is a valid receipt event
  - for L1-backed create, funding receipt must bind to an L1 anchor and be checked against L1 events

### 11.2 Claim multiple times / duplicated notes under soundness failure

- **Attack**: under an L2 soundness bug, attacker causes multiple “payout” notes to appear.
- **Mitigation**:
  - Attested Ledger already dedups by `noteHashInner` for authoritative balance counting.
  - Additionally, paylink payout receipts should be keyed to the specific payout note (`noteHashInner`)
    or to a unique `(paylinkAddress, payoutNonce)`.
  - For **L1-backed create**, depositor-side rehydration should also dedup funding receipts by the L1
    deposit key `(messageKey, messageLeafIndex)` (one funding per L1 message).

### 11.3 Pretend claim-to-L2 is claim-to-L1 (or vice versa)

- **Attack**: custom client labels the operation differently to trick accounting.
- **Mitigation**:
  - classification is by observed artifacts (incoming note vs outbox message), not client label.
  - no receipt ⇒ not authoritative.

### 11.4 Receipt replay

- **Attack**: reuse old receipts to mark unrelated value authoritative.
- **Mitigation**:
  - bind receipts to `noteHashInner` (for L2 payouts) or to a unique `exitIntentNonce` (for L1 exits).
  - (optional but recommended) push an on-chain nullifier derived from the receipt binding key.

---

## 12. Feasibility notes and potential problems

### 12.1 Storage and recovery

The biggest win of this “log-based” approach is that it makes paylink provenance recoverable from the
same primitives Attested Ledger v3 already relies on: encrypted private events + signatures.

The biggest engineering risk is **ensuring the right party receives the right encrypted event** even
when the token recipient is a contract (funding case). Pattern 1 (token-level `receipt_recipient`)
addresses this directly.

### 12.2 App Clip constraints

Claim/refund often happens in an App Clip context. If App Clip does not run a full PXE sync, you’ll
need a plan for:

- how it fetches the encrypted receipt events it needs (range queries, minimal sync, or backend help)
- how it persists enough state so the main app can later rehydrate authoritative annotations

### 12.3 Reorg handling

Receipts should follow the same policy as `LOCAL_LEDGER_V3.md`:

- receipts are signed artifacts and may be kept across reorgs
- annotations are rolled back by checkpoint
- re-annotation is idempotent keyed by `noteHashInner`

For “exit intent” records (claim/refund to L1), you’ll need an equivalent rollback boundary and
idempotency key.

---

## 13. Migration tie-in (why depositor-visible logs matter)

`PAYLINK_MIGRATION.md`’s compromise path requires the depositor to know, at snapshot S:

- which paylinks were funded (and how much)
- which of those are unclaimed (nullifier not present as of S)

If paylink funding provenance is only in link blobs, a backend outage or local DB loss makes this
incomplete. Depositor-visible funding logs make the depositor’s “outstanding paylinks accounting”
recoverable from chain alone.

---

## 14. Open questions (to resolve before implementation)

- **Token vs paylink responsibility**: adopt Pattern 1 (token-level `receipt_recipient`) or implement
  a clean Pattern 2 that does not duplicate/fragment capsule responsibilities.
- **Exact L1 anchor format for L1-backed paylinks**: decide whether to bind to
  `(messageKey, messageLeafIndex)`, L1 tx hash, or a portal event tuple.
- **Exit intent lifecycle**: define Attested Ledger stored type and finalization checks for paylink
  claim/refund to L1 (analogous to the “withdraw lifecycle” gap in `LOCAL_LEDGER_V3.md`).

