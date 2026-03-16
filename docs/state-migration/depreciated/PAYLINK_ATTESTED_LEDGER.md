# Paylink → Attested Ledger Provenance (Log-Based Receipts)

Last updated: 2026-03-11

> **Note**: L1 paylink was removed for the initial release on alpha, but there is a chance we'll
> bring it back. `pr/alpha_account` is the branch that has the latest L1 paylink implementation of
> contract, SDK, and tests.

> **Scope**: How to make notes produced by paylink interactions **authoritative** in the Attested
> Ledger, **without relying on the paylink link blob** (i.e. receipts are recoverable from chain
> after a full reload / link server outage).
>
> **Primary reference**: `ATTESTED_LEDGER.md` (receipt + sender-change events, `noteHashInner`
> keying, reorg behavior).

---

## TL;DR

Paylinks need **chain-recoverable provenance** so a wallet can rebuild "authoritative balance" after
a full Attested Ledger wipe or paylink backend outage. The key constraint is that paylink escrows
are **bearer-readable**: anyone with the link secret can locate the paylink instance and decrypt
escrow- delivered logs/ciphertexts. Therefore, anything emitted "to the escrow" is not sufficient to
decide who may credit value; it can only be used as a **funding anchor** that proves a paylink was
funded by an enrolled Obsidion depositor.

To safely credit claim/refund outputs, the claim/refund operation must produce its own **receipt**
binding: (1) the specific payout output note, (2) the paylink instance, and (3) the funding anchor.
The receipt should be signed by the **claimer/refunder's enrolled device key** so "creditability" is
tied to an Obsidion client, not merely possession of a link. With this chain, Attested Ledger can
treat paylink claim/refund like a normal incoming transfer keyed by `noteHashInner`.

> **Security note (2026-03-11)**: The claimer's own device signature alone is **not sufficient** to
> make a claimed note authoritative. It only proves "I received this" — it says nothing about
> whether the funding was legitimate. Under a soundness bug, an attacker could fund a paylink with
> an inflated amount and send the link to a victim; the victim's device would happily sign a receipt
> for the inflated note, crediting illicit funds as authoritative. **The claimant must also verify
> the deposit-time `RecipientEvent`** (bearer-readable via the link secret) to confirm the paylink
> was funded by an enrolled Obsidion device. See Section 8.2 for the resolved design.

---

## Table of contents

- [1. Goal and non-goals](#1-goal-and-non-goals)
- [2. Background: what "authoritative" means (Attested Ledger v3)](#2-background-what-authoritative-means-attested-ledger-v3)
- [3. Paylink-specific constraints](#3-paylink-specific-constraints)
- [4. Design summary: paylink contracts emit recoverable receipts](#4-design-summary-paylink-contracts-emit-recoverable-receipts)
- [5. Contract structure (as implemented)](#5-contract-structure-as-implemented)
  - [5.1 Funding: `deposit()`](#51-funding-deposit)
  - [5.2 Claim/refund](#52-claimrefund)
- [6. Receipt payloads (what must be signed)](#6-receipt-payloads-what-must-be-signed)
  - [6.1 Funding receipt payload (`deposit`)](#61-funding-receipt-payload-deposit)
  - [6.2 Change receipt payload (deposit, depositor-side)](#62-change-receipt-payload-deposit-depositor-side)
  - [6.3 Claim/refund receipt payload](#63-claimrefund-receipt-payload)
- [7. Event shapes (encrypted private events)](#7-event-shapes-encrypted-private-events)
  - [7.1 Depositor-visible funding event](#71-depositor-visible-funding-event)
  - [7.2 Sender change event (depositor-visible)](#72-sender-change-event-depositor-visible)
  - [7.3 Claim/refund event (claimer-visible)](#73-claimrefund-event-claimer-visible)
- [8. Attested Ledger accounting rules (by flow)](#8-attested-ledger-accounting-rules-by-flow)
  - [8.1 Paylink create: `deposit()`](#81-paylink-create-deposit)
  - [8.2 Paylink claim/refund: caller receives an incoming note](#82-paylink-claimrefund-caller-receives-an-incoming-note)
- [9. Attack analysis (what can go wrong, and what the rules prevent)](#9-attack-analysis-what-can-go-wrong-and-what-the-rules-prevent)
- [10. Feasibility notes and potential problems](#10-feasibility-notes-and-potential-problems)
- [11. Migration tie-in (why depositor-visible logs matter)](#11-migration-tie-in-why-depositor-visible-logs-matter)
- [12. Open questions (to resolve before implementation)](#12-open-questions-to-resolve-before-implementation)

## 1. Goal and non-goals

- **Goal**: Any value that a user should be able to withdraw/migrate must be backed by a provenance
  artifact that survives:
  - full Attested Ledger wipe
  - full PXE resync
  - paylink backend (link storage) outage
- **Goal**: Paylink lifecycle should be representable as Attested Ledger accounting:
  - `deposit()` (fund escrow) is an **outgoing** authoritative flow for depositor
  - `claim()` is an **incoming** authoritative flow for claimant
  - `refund_pre_claim()` / `refund_post_claim()` is an **incoming** authoritative flow for depositor
- **Non-goal**: Preserve "existing links keep working across rollup migration".
  `PAYLINK_MIGRATION.md` argues this is infeasible under the soundness-bug threat model.

---

## 2. Background: what "authoritative" means (Attested Ledger v3)

From `ATTESTED_LEDGER.md`, the Attested Ledger:

- keys annotations by **`noteHashInner`** (reorg-stable)
- treats notes as authoritative when there is a matching **signed receipt** (or deposit provenance)
- rehydrates sender change notes from **`SenderEvent`** (not from local-only records)

The "normal transfer" reference artifacts are:

- **Recipient provenance**: `RecipientEvent` (encrypted to recipient, verified by ECDSA P-256)
- **Sender change provenance**: `SenderEvent` (encrypted to sender; used to locate + annotate
  change)

This doc extends that model to paylinks.

---

## 3. Paylink-specific constraints

Paylinks differ from normal peer-to-peer transfers:

- The escrow recipient at funding time is a **contract address**, not the final human recipient.
- The final recipient is unknown at funding time for "send-to-unknown" flavors (email, twitter).
- Link payloads are an off-chain dependency (backend + delivery channel); we want to avoid needing
  them for provenance recovery.

### 3.0 Key assumption: escrow-delivered logs are bearer-readable

For paylinks, assume the link secret is powerful enough that **anyone who knows the link** can:

- locate the paylink instance on-chain, and
- decrypt paylink/escrow-delivered ciphertext/logs/events (directly or via `process_message`)

This implies:

- Any receipt/log delivered "to the escrow contract" should be treated as **bearer-visible**.
- Therefore, escrow-delivered receipts are **not sufficient** to decide _who_ is allowed to credit
  an incoming payout as authoritative; they can only serve as a **funding anchor** ("this paylink
  was funded by an Obsidion-enrolled depositor for amount A").

---

## 4. Design summary: paylink contracts emit recoverable receipts

### 4.1 Principle

Every paylink flow that changes a user's authoritative balance must produce an **on-chain encrypted
event** containing a **verifiable P-256 signature** binding the operation.

### 4.2 Two receipt families for paylinks

Paylinks need two "receipt families" that mirror normal transfers but cover escrow semantics:

- **A. Funding receipts (depositor-side)**: emitted during `deposit()`.
  - Used to reconstruct the depositor's historical paylink funding outflows without link blobs.
  - Also used for paylink migration accounting ("unclaimed at S").
- **B. Payout receipts (claimer/refunder-side)**: emitted during `claim()` / `refund_*()`.
  - Used to make the claimant/refunder's received value authoritative.

### 4.3 Visual: provenance chain

```mermaid
flowchart TD
  A[Depositor funds paylink escrow] --> B[Funding anchor exists on-chain]
  B --> C[Claim/refund produces output note]
  C --> D[Claimer receipt binds output noteHashInner, paylink address, funding anchor]
  D --> E[Attested Ledger: credit note as authoritative]
```

---

## 5. Contract structure (as implemented)

The paylink contract (`PaylinkEmail`) uses a `PaylinkNote` stored as `SinglePrivateImmutable`:

```noir
struct PaylinkNote {
    hash: Field,         // commitment (email hash, zkpassport hash, etc.)
    sender_hash: Field,  // Poseidon2(sender_address) -- for refund authorization
    data: Field,         // packed: amount (u128) | from_claimable (u64) | until_claimable (u64)
}
```

Shared logic lives in the `paylink_note` lib (used by all flavors: email, twitter, zkpassport).
`_get_note()` reads the note and pushes a nullifier to prevent replay (one claim/refund per
paylink).

### 5.1 Funding: `deposit()`

**`deposit(amount, emailhash, from_claimable, until_claimable)`** (initializer):

- `sender = msg_sender()`, `sender_hash = Poseidon2(sender)`
- packs amount + timestamps into `PaylinkNote.data`
- stores the note as `SinglePrivateImmutable` (delivered `OFFCHAIN`)
- calls `Token::transfer_private_to_private(sender, self.address, amount, 0)` to fund the escrow

**Receipt delivery problem** (unchanged from prior analysis): a naive
`transfer_private_to_private(sender, escrow, ...)` delivers `RecipientEvent` to the escrow, not the
depositor. Two workable patterns:

- **Pattern 1 (token-level extension)**: token transfer accepts an explicit `receipt_recipient`:
  - tokens go to `escrow`
  - `RecipientEvent` goes to `depositor` (and `SenderEvent` goes to `depositor` as usual)
- **Pattern 2 (paylink-level re-emit)**: paylink re-emits a copy of the receipt to depositor
  - requires the paylink to have access to the same receipt bytes the token consumed

This doc assumes **Pattern 1** (cleanest for "log-based recovery" with minimal duplication).

> **Current state**: `deposit` passes `note_randomness = 0` and uses Wonderland `Token`, not
> ObsidionToken. Switching to ObsidionToken with caller-provided randomness + capsule is a
> prerequisite for receipt/provenance support.

### 5.2 Claim/refund

**`claim(jwt: JWTInput)`**:

- `sender = msg_sender()` (claimer is the caller, not a constructor arg)
- verifies JWT, extracts `pre_email_hash`
- calls `execute_claim(sender, self.address, storage_slot, pre_email_hash, context)` which:
  - reads + nullifies the `PaylinkNote`
  - enforces claim window: `from_claimable <= now <= until_claimable`
  - asserts `note.hash == commitment_hash`
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
- verifies `aud_hash` and `jwk_id` against `EmailRegistry`

**`refund_pre_claim()` / `refund_post_claim()`**:

- `sender = msg_sender()` (refunder must be the original depositor)
- calls `execute_refund(sender, self.address, storage_slot, context)` which:
  - reads + nullifies the `PaylinkNote`
  - asserts `Poseidon2(sender) == note.sender_hash` (refund authorization)
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
  - returns `(from_claimable, until_claimable)`
- `refund_pre_claim` enforces `now < from_claimable` (before claim window opens)
- `refund_post_claim` enforces `now > until_claimable` (after claim window closes)

**Receipt needs**: same as prior analysis -- escrow transfers to claimer/refunder via ObsidionToken,
`RecipientEvent` delivered to the recipient (`sender` / claimer). Because escrow-delivered logs are
bearer-readable (Section 3.0), the claim/refund operation must produce its own receipt binding:
payout output note -> paylink instance -> funding anchor (Section 8.2).

> **Current state**: all claim/refund paths pass `note_randomness = 0` and use Wonderland `Token`.

---

## 6. Receipt payloads (what must be signed)

This section defines _what to bind_, not the final byte layout. Byte layout should follow the same
discipline as `ATTESTED_LEDGER.md` receipts:

- **domain separator**
- fixed-width big-endian encodings
- include `l1_block_number` (TOCTOU anchor) where enrollment checks matter

### 6.1 Funding receipt payload (`deposit`)

**Purpose**: prove "an enrolled Obsidion device authorized funding this specific paylink escrow".

Bind at least:

- **paylink instance address** (AztecAddress)
- **token address** (AztecAddress)
- **amount** (u128)
- **flavor commitment hash** (Field) -- `emailhash` in the email flavor
- **escrow token note binding**: `escrow_token_note_hash_inner` (preferred) or
  `(escrow_owner, slot, randomness)`
- **l1_block_number** (u64) (optional but recommended)
- **sender identity binding**:
  - `sender_tpk_m_hash`
  - `sender_key_hash` (or allow recompute from pubkey)

### 6.2 Change receipt payload (deposit, depositor-side)

Reuse the existing sender-change model:

- event is encrypted to depositor
- attested ledger locates the depositor change note by `(txHash, noteRandomness)`
- conservation audit closes the "inflated change" hole

Key difference vs normal transfers: the "recipient note hash inner" in the sender-change payload is
the escrow's recipient note hash, not a human recipient's note hash. That's fine: it's just a stable
join key within the tx.

### 6.3 Claim/refund receipt payload

**Purpose**: make the claimant/refunder's incoming L2 note authoritative without relying on link
data.

Bind at least:

- **paylink instance address**
- **token address**
- **amount**
- **recipient token note binding**: `recipient_token_note_hash_inner` (preferred) or
  `(recipient, slot, randomness)`
- **claim/refund type** (domain separator is usually sufficient)
- **l1_block_number** (optional but recommended for enrollment TOCTOU)
- **deposit note hash** (required): `deposit_note_hash_inner` from the deposit-time token note
  created in the escrow. This field serves as the **funding anchor** and as a **lookup key** into
  the escrow's bearer-readable logs — the claimant uses it to find and verify the deposit
  `RecipientEvent` without ambiguity (no heuristic matching by amount/timestamp needed).
- **claim proof context hash** (optional; flavor-specific)

**Signer**: For paylinks, prefer the receipt to be signed by the **claimer/refunder's enrolled
device key**, not by the escrow. Rationale:

- escrow-delivered artifacts are bearer-readable (Section 3.0), so the creditability decision should
  be tied to the claimant/refunder's enrolled key (Obsidion client provenance), and
- the receipt then becomes the analogue of a transfer receipt: "an enrolled Obsidion client asserts
  that this specific payout output is creditable".

**Critical**: the claimer's device signature alone does not make the note authoritative. The
claimant must also verify the deposit-time `RecipientEvent` (see Section 8.2).

---

## 7. Event shapes (encrypted private events)

This doc uses "RecipientEvent" and "SenderEvent" as names to connect to `ATTESTED_LEDGER.md`, but
paylinks may need additional structs for clarity.

### 7.1 Depositor-visible funding event

**Goal**: after a full reload, the depositor can scan their private events and recover:

- "I funded paylink P with amount A"
- the corresponding `noteRandomness` (for locating/annotating change notes)
- the signed receipt blob (for verification)

Minimum fields:

- **paylink address**
- **amount**
- **noteRandomness** (so sender-side change can be located)
- **sender identity fields** (tpk/key hash)
- **crypto blob** (pubkey + sig, like `ATTESTED_LEDGER.md`)

### 7.2 Sender change event (depositor-visible)

Reuse the existing `SenderEvent` flow:

- event encrypted to depositor
- locate change note by `(txHash, noteRandomness)`
- conservation audit checks that the paylink funding amount + change matches spent inputs

### 7.3 Claim/refund event (claimer-visible)

Use `RecipientEvent`-style event encrypted to the claimant/refunder, keyed by `noteHashInner`, so it
can slot into the existing `markNoteAuthoritativeByReceipt` path with minimal changes.

The key additional field vs normal transfers is the **`deposit_note_hash_inner`** (Section 6.3).
This serves two purposes:

1. **Funding anchor**: proves the payout originates from a specific funded paylink instance, rather
   than treating "any receipt for amount X" as sufficient.
2. **Lookup key**: enables direct discovery of the deposit `RecipientEvent` in the escrow's
   bearer-readable logs during full-reload rehydration. The claimant scans the escrow's logs, finds
   the deposit `RecipientEvent` whose `noteHashInner` matches, and verifies its P256 signature
   against enrolled device keys. No ambiguous heuristic matching needed.

---

## 8. Attested Ledger accounting rules (by flow)

### Visual: paylink create -> claim/refund flows

```mermaid
sequenceDiagram
  participant D as Depositor wallet
  participant P as PaylinkEmail escrow
  participant T as ObsidionToken
  participant ER as EmailRegistry
  participant C as Claimer
  participant LDB as AttestedLedger

  Note over D: deposit(amount, emailhash, from_claimable, until_claimable)
  D->>P: deposit(...)
  P->>P: store PaylinkNote(emailhash, sender_hash, packed_data)
  P->>T: transfer_private_to_private(D, P, amount, noteRandomness, capsule)
  T->>D: deliver SenderEvent (to depositor)
  D->>LDB: record paylink_fund + annotate change note

  Note over C: claim(jwt)
  C->>P: claim(jwt)
  P->>P: verify JWT, extract pre_email_hash
  P->>P: _get_note() + nullify, enforce claim window, assert hash match
  P->>T: transfer_private_to_private(P, C, amount, noteRandomness, capsule)
  T->>C: deliver RecipientEvent (claimer-visible)
  P->>ER: assert_aud_and_jwk_id(aud_hash, jwk_id)
  C->>LDB: verify receipt + verify funding anchor + annotate note authoritative

  Note over D: refund_post_claim() [after claim window expires]
  D->>P: refund_post_claim()
  P->>P: _get_note() + nullify, assert sender_hash match, enforce now > until_claimable
  P->>T: transfer_private_to_private(P, D, amount, noteRandomness, capsule)
  T->>D: deliver RecipientEvent (refunder-visible)
  D->>LDB: verify receipt + annotate note authoritative
```

### 8.1 Paylink create: `deposit()`

**What happens on-chain**:

- depositor calls `deposit(amount, emailhash, from_claimable, until_claimable)`
- `PaylinkNote { hash: emailhash, sender_hash: Poseidon2(msg_sender()), data: packed }` is stored
- depositor's tokens are transferred to escrow via `transfer_private_to_private`
- depositor spends notes, escrow receives a note, depositor may receive a change note
- depositor receives encrypted events:
  - funding receipt (paylink + amount + randomness + sig)
  - sender change event (if change > 0)

**Attested Ledger actions (depositor)**:

- **Record paylink funding outflow** as an authoritative ledger entry (the funding receipt is the
  provenance artifact).
- **Annotate depositor change note** via sender-change event + conservation audit
  (`change_derived`).

Important: the escrow's received note is not in the depositor's PXE; the depositor does not annotate
it. Instead, the depositor's authoritative balance impact is represented by:

- the fact that their authoritative notes were spent in the funding tx, and
- the authoritative change note (if any) being credited back.

### 8.2 Paylink claim/refund: caller receives an incoming note

**What happens on-chain**:

- **Claim**: `claim(jwt)` -- verifies JWT, enforces claim window
  (`from_claimable <= now <= until_claimable`), asserts `note.hash == pre_email_hash`, transfers
  escrow -> `msg_sender()` via token, verifies `aud_hash` + `jwk_id` against EmailRegistry.
- **Refund**: `refund_pre_claim()` (before window) or `refund_post_claim()` (after window) --
  asserts `Poseidon2(msg_sender()) == note.sender_hash`, transfers escrow -> `msg_sender()` via
  token.
- In both cases, `_get_note()` pushes a nullifier preventing replay.
- Recipient (`msg_sender()`) receives:
  - the token note
  - an encrypted receipt event (once ObsidionToken is used)

**Attested Ledger actions (claimer/refunder)** -- two-step verification:

1. **Verify own claim receipt** (same as normal incoming transfer):

   - pair by `noteHashInner`
   - verify the claimer's P256 device signature
   - this proves "my enrolled device witnessed and authorized this claim"

2. **Verify deposit-time receipt** (paylink-specific, required):

   - extract `deposit_note_hash_inner` from the claim receipt (Section 6.3)
   - use it as a lookup key to find the deposit `RecipientEvent` in the escrow's bearer-readable
     logs
   - verify the deposit receipt's P256 signature against enrolled device keys
   - this proves "the paylink was funded by a legitimate enrolled Obsidion depositor"
   - **without this step, the claimant's own signature is not sufficient** -- it only proves "I
     received this", not that the funding was legitimate (see Security note in TL;DR)

3. **Annotate**: if both verifications pass, annotate note as authoritative
   (`provenanceType = "receipt"`)

**Full-reload rehydration**:

- claimant decrypts their own claim `RecipientEvent` -> finds `deposit_note_hash_inner`
- scans escrow's logs (bearer-readable, on-chain) -> finds deposit `RecipientEvent` by matching
  `noteHashInner == deposit_note_hash_inner`
- re-verifies deposit receipt signature
- re-annotates note as authoritative (idempotent, keyed by `noteHashInner`)
- all data is chain-recoverable; no KV store or link blob dependency

---

## 9. Attack analysis (what can go wrong, and what the rules prevent)

### 9.1 Inflate paylink funding on L2

- **Attack**: attacker exploits a soundness bug to fund a paylink escrow with an inflated amount
  (without actually spending real notes), then sends the link to a victim. If the victim claims
  without verifying the deposit receipt, the victim's device would sign a receipt for the inflated
  note, crediting illicit funds as authoritative.
- **Mitigation** (two-step verification, Section 8.2):
  - the claimer's own device signature alone is **not sufficient** -- it only proves "I received
    this", not that the funding was legitimate
  - before annotating as authoritative, the claimant **must verify the deposit-time
    `RecipientEvent`** (bearer-readable via the link secret) to confirm the funding was signed by an
    enrolled Obsidion device
  - inflated funding from a non-enrolled or compromised client won't have a valid deposit receipt,
    so the claimant's attested ledger will refuse to mark the note authoritative

### 9.2 Claim multiple times / duplicated notes under soundness failure

- **Attack**: under an L2 soundness bug, attacker causes multiple "payout" notes to appear.
- **Mitigation**:
  - Attested Ledger already dedups by `noteHashInner` for authoritative balance counting.
  - Additionally, paylink payout receipts should be keyed to the specific payout note
    (`noteHashInner`) or to a unique `(paylinkAddress, payoutNonce)`.

### 9.3 Pretend different operation type

- **Attack**: custom client labels the operation differently to trick accounting.
- **Mitigation**:
  - classification is by observed artifacts (incoming note), not client label.
  - no receipt => not authoritative.

### 9.4 Receipt replay

- **Attack**: reuse old receipts to mark unrelated value authoritative.
- **Mitigation**:
  - bind receipts to `noteHashInner` for payouts.
  - (optional but recommended) push an on-chain nullifier derived from the receipt binding key.

---

## 10. Feasibility notes and potential problems

### 10.1 Storage and recovery

The biggest win of this "log-based" approach is that it makes paylink provenance recoverable from
the same primitives Attested Ledger v3 already relies on: encrypted private events + signatures.

The biggest engineering risk is **ensuring the right party receives the right encrypted event** even
when the token recipient is a contract (funding case). Pattern 1 (token-level `receipt_recipient`)
addresses this directly.

### 10.2 App Clip constraints

Claim/refund often happens in an App Clip context. If App Clip does not run a full PXE sync, you'll
need a plan for:

- how it fetches the encrypted receipt events it needs (range queries, minimal sync, or backend
  help)
- how it persists enough state so the main app can later rehydrate authoritative annotations

### 10.3 Reorg handling

Receipts should follow the same policy as `ATTESTED_LEDGER.md`:

- receipts are signed artifacts and may be kept across reorgs
- annotations are rolled back by checkpoint
- re-annotation is idempotent keyed by `noteHashInner`

---

## 11. Migration tie-in (why depositor-visible logs matter)

`PAYLINK_MIGRATION.md`'s compromise path requires the depositor to know, at snapshot S:

- which paylinks were funded (and how much)
- which of those are unclaimed (nullifier not present as of S)

If paylink funding provenance is only in link blobs, a backend outage or local DB loss makes this
incomplete. Depositor-visible funding logs make the depositor's "outstanding paylinks accounting"
recoverable from chain alone.

---

## 12. Open questions (to resolve before implementation)

- **Token vs paylink responsibility**: adopt Pattern 1 (token-level `receipt_recipient`) or
  implement a clean Pattern 2 that does not duplicate/fragment capsule responsibilities.

---

## 13. Resolved decisions

### 13.1 Claimant must verify deposit receipt (resolved 2026-03-11)

**Problem**: The original design in Section 8.2 treated claim/refund "like a normal incoming
transfer" — pair by `noteHashInner`, verify claimer's own signature, done. This is insufficient
because the claimer's device signature only proves "I received this", not that the funding was
legitimate. Under a soundness bug, an attacker could create a paylink with inflated funds and the
victim's wallet would credit them as authoritative.

**Resolution**: Two-step verification (Section 8.2 updated):

1. Verify claimer's own claim `RecipientEvent` (device signature)
2. Verify the deposit-time `RecipientEvent` from escrow's bearer-readable logs (depositor's device
   signature)

Both must pass for the note to be marked authoritative.

### 13.2 Claim receipt includes `deposit_note_hash_inner` (resolved 2026-03-11)

**Problem**: How does the claimant find the deposit `RecipientEvent` in the escrow's logs,
especially during full-reload when no local state exists?

**Resolution**: The claim receipt payload (Section 6.3) includes `deposit_note_hash_inner` — the
`noteHashInner` of the token note created in the escrow at deposit time. This serves as both:

- a **funding anchor** binding the claim to a specific deposit
- a **lookup key** for direct discovery of the deposit `RecipientEvent` in the escrow's logs (no
  heuristic matching by amount/timestamp needed)
