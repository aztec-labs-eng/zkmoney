---
title: Paylink memo (ULT-796) — implementation plan
---

# Paylink memo (ULT-796)

Let a paylink creator attach a short free-text memo. The memo is escrowed in the `PaylinkNote` and,
on claim or refund, rides the oxide token `Transfer.meta` so the recipient's wallet sees it exactly
the way it sees a memo on a plain send — including after a device restore, when
`TransferEventScanner` rebuilds receive rows from chain events alone.

## Constraints discovered

- **Note capacity.** aztec-nr v5.2.0: `MESSAGE_PLAINTEXT_LEN = 12`, `MAX_MESSAGE_CONTENT_LEN = 11`,
  `MAX_NOTE_PACKED_LEN = 11 − 3 = 8`. `PaylinkNote` packs to 6 fields today, so **2 fields are
  free**. `data` is fully used (u128 + 2×u64 = 32 bytes), and the email bindings can't be
  repurposed. The private log is always 16 fields, so a fuller note costs no extra DA.
- **Transfer meta.** `OxideToken::TRANSFER_META_LEN = 7` fields, delivered unconstrained to `to` in
  the `Transfer` event. The wallet's TLV codec (`packages/sdk/src/services/transferMeta.ts`) reads
  31 bytes per field: `[0x01 version][0x01 type=memo][len][utf8…][0x00 end]`. Decode is total and
  zero-fill terminates the stream, so a 2-field prefix padded with 5 zero fields decodes cleanly.
- **Who reads the claim event.** The claimer's own flow inserts the claim row pre-submit and the
  scanner dedups on `txHash`, so in the normal path the memo on the row must come from the note
  (`sync_note`). The event memo matters for the restore path (`TransferEventScanner` re-ingests
  `Transfer` events with no local rows) and any future third-party ingest. Both are covered by the
  same plumbing.
- **Sender tag can't ride.** The claim event's `from` is the escrow address, so a creator tag in
  meta would fail the scanner's registry check and be dropped. Don't send one.
- **Contract change fallout.** Both paylink classes change (new note field + new `deposit` arg), so:
  new class ids in every config profile (`assertEscrowClass` fails closed against the served id),
  new `deposit` selectors in the ClaimFPC policy (`buildClaimFpcPerCallEntries` derives them from
  the artifact, so a redeploy picks them up), and `pnpm recompile:paylinks` for the class-id print.
  Existing links are bricked by the class roll — acceptable under the pre-release no-back-compat
  posture, but the deploy is a coordinated one.

## Design

Memo bytes are stored **pre-encoded as the first `PAYLINK_MEMO_LEN = 2` fields of a TLV
`Transfer.meta` stream**. The contract never parses them: deposit stores them, claim/refund copy
them into `meta[0..2]` and zero the rest. The TS side encodes with the existing
`buildTransferMeta({ memo })` and truncates to what fits
(`PAYLINK_MEMO_MAX_BYTES = 2·31 − 1 − 2 = 59` UTF-8 bytes), and decodes with the existing
`decodeTransferMeta` after padding to 7 fields.

Why not raw UTF-8 in the note and TLV-wrap in-circuit: it saves nothing (the 3 header bytes are the
only overhead) and adds byte-packing constraints to every claim.

Why not put the memo in the link fragment: the note is the source of truth the claimer syncs anyway;
the fragment stays a bearer secret with no user content. The accountless `/link` landing page
therefore can't show the memo before sign-in — acceptable for v1, noted below.

## Phases

### 1. Noir — `paylink_note` lib + both flavours

`packages/contracts/contracts/libs/paylink_note/src/lib.nr`

- `pub global MEMO_LEN: u32 = 2;` with a comptime assert that `6 + MEMO_LEN <= MAX_NOTE_PACKED_LEN`
  (import from `aztec::messages::logs::note`).
- `PaylinkNote` gains `pub memo: [Field; MEMO_LEN]` (last field; keep `hash` first —
  `PAYLINK_NOTE_STORAGE_SLOT = 1n` depends on the storage layout, not the field order, but don't
  reorder anyway).
- `transfer(...)` takes `meta: [Field; OxideToken::TRANSFER_META_LEN]` instead of hardcoding zeros.
  Add `fn memo_to_meta(memo: [Field; MEMO_LEN]) -> [Field; TRANSFER_META_LEN]` (copy + zero fill).
- `execute_claim` and `execute_refund` pass `memo_to_meta(note.memo)`. Refund carries it too: the
  creator gets their own memo back on the refund row, and it keeps one code path.
- Add a `#[test]` that `memo_to_meta` round-trips the prefix and zero-fills the tail.

`paylink_direct/src/main.nr`, `paylink_email/src/main.nr`

- `deposit(..., memo: [Field; MEMO_LEN])` appended last; stored on the note. The deposit's own
  `transfer(sender → escrow)` keeps zero meta (nobody reads the escrow's event).

Then `pnpm build-contracts` (or `-contract paylink_direct -contract paylink_email`) +
`pnpm codegen`; run `cd packages/backend && pnpm recompile:paylinks` to print the new class ids.

### 2. Core constant

`packages/core/src/constants/index.ts`: `PAYLINK_MEMO_LEN = 2` next to `TRANSFER_META_LEN`.
(`PAYLINK_MEMO_MAX_BYTES` is derived in sdk beside `TRANSFER_MEMO_MAX_BYTES`, where
`BYTES_PER_FIELD` lives.)

### 3. SDK

`packages/sdk/src/services/transferMeta.ts`

- `export const PAYLINK_MEMO_MAX_BYTES = PAYLINK_MEMO_LEN * BYTES_PER_FIELD - 1 - 2`.
- `export function buildPaylinkMemo(memo: string | undefined): Fr[]` →
  `buildTransferMeta({ memo: truncateUtf8(memo, PAYLINK_MEMO_MAX_BYTES) }).slice(0, PAYLINK_MEMO_LEN)`;
  empty/undefined → zero fields.
- `export function decodePaylinkMemo(memo: readonly FieldLike[]): string | undefined` → pad to
  `TRANSFER_META_LEN`, `decodeTransferMeta(...).memo`.
- Unit tests in `packages/sdk/test/transferMeta.test.ts`: round-trip, 59-byte truncation at a
  codepoint boundary, empty → all-zero, padded decode equals full-meta decode.

`paylink/processors/BasePaylinkProcessor.ts` — `PaylinkConstructorArgs.memo?: string`; both
processors append `buildPaylinkMemo(args.memo)` as the last deposit arg. Update
`paylinkService.test.ts` "constructor arguments" expectations.

`paylink/paylinkNoteData.ts` — `RawPaylinkNote.memo: Fr[]`; `PaylinkNoteView.memo?: string` via
`decodePaylinkMemo`. Extend `paylinkNoteData.test.ts`.

`PaylinkService.ts`

- `PaylinkInitParams.memo?: string` (flows through `getConstructorArgs`).
- `createSponsoredPaylink(args)` gains `memo?: string`, forwarded into `getConstructorArgs`.
- `sync_note` returns the memo through `buildPaylinkNoteView` unchanged.
- Nothing on the claim/refund routers changes: the contract sources the meta from the note.

`transferEventSource.ts` — no change; `ScannedTransferEvent.memo` already decodes from `event.meta`.

### 4. front-core

- `PaylinkTransaction.memo?: string` (`types/transactions.ts`);
  `TxLifecycleService.recordPreSubmitPaylinkRow` params and
  `TransactionStorage.patchPaylinkSynthRow` accept `memo`.
- `usePaylink.createDirectPaylink` / `usePaylinkEmail.createEmailPaylink`: new `memo?: string` param
  → `initParams.memo` and the pre-submit PAY row.
- Claim paths (`usePaylink.claimPaylink`, `usePaylinkEmail` claim): the flow already has
  `paylinkParams`; call `paylinkService.sync_note` before the pre-submit CLAIM row (the claim
  reconstructs the contract anyway) and write `memo` on the row. If the sync throws, the row is
  written without a memo — never block the claim.
- `useRefundPaylink`: the refund row is the create row (`refundTxHash`), which already carries
  `memo` from creation. No change.
- `TransferEventScanner` — no change; it already writes `event.memo`.
- Tests: `test/hooks/usePaylink.test.ts` (create args carry memo; claim row carries note memo),
  `test/storages/TransactionStorage.test.ts` (patch memo).

### 5. web-wallet

- `NewLinkScreen.tsx`: add a "Note (optional)" input on the amount phase, mirroring
  `PayAmountForm`'s memo field with `maxLength` derived from `PAYLINK_MEMO_MAX_BYTES`; show it on
  the review sheet.
- `sponsoredPaylink.ts`: `createSponsoredPaylinkFlow` takes `memo`, passes it to
  `svc.createSponsoredPaylink` and `startPaylinkRow`/`finishPaylinkRow`; `viewLink` returns `memo`
  from `sync_note` onto `PaymentLink.memo`; `claimSponsoredLinkFlow` writes it on the CLAIM row.
- `LinkViewScreen.tsx`: render `link.memo` under the amount when present (signed-in only — the
  accountless page has no note access).
- `TxDetailModal.tsx` / `activityView.ts`: paylink rows show `memo` the same way token rows do.

### 6. wallet-mobile

The SwiftUI link form already collects `note` (`SendFundsLinkContentView`, event
`{ amount, note, expirationDays }`) and only echoes it on the success step. Thread it:
`SendFundsLinkNative.tsx` passes `note` into `createDirectPaylink` / `createEmailPaylink`. Claim
display: the claim screen's note view gets `memo` from `PaylinkNoteView`; add a "Note" row to the
claim detail (`NativeClaimPaylink*` props) — small SwiftUI change, colocated VM.

### 7. Deployment + policy

- New paylink class ids → `packages/backend/config-service/profiles/*.json` (`paylinkDirect`,
  `paylinkEmail` entries) for every profile that states them.
- ClaimFPC redeploy: `deposit` selectors change; `buildClaimFpcPerCallEntries` derives them from the
  new artifacts. Re-run the gas-budget cross-check (`claimFpcGasBudgets` measured fixtures for
  `paylink_direct.deposit` / `.claim`) — expected unchanged (fixed-size log, private-only calldata),
  but the assert is what proves it.
- `docs/paylink/paylink-contracts.md` §2/§3/§4 and `docs/paylink/paylinks.md` §3: note struct,
  `transfer(meta)`, deposit signature, memo budget.

### 8. Verification

- Noir unit: `memo_to_meta` test; `nargo test` in `paylink_note`.
- SDK unit: transferMeta paylink helpers, processor arg order, note view decode.
- SDK sandbox: extend `test/paylink/direct/happy-path.test.ts` "deposit -> claim" — create with a
  memo, `sync_note` returns it, and after the claim mines, `wallet.getPrivateEvents(Transfer)` for
  the claimer has `decodeTransferMeta(event.meta).memo === memo`. Same assertion for refund on the
  creator. Email flavour: `email/happy-path-zk.test.ts` create-with-memo + `sync_note`.
- front-core e2e: `test/e2e/webWalletTransferScan.e2e.ts` gains a case where a fresh scanner (empty
  store) ingests a claim `Transfer` and the row carries the memo — this is the restore-path
  guarantee the ticket is about.

## Out of scope / follow-ups

- Memo on the accountless `/link` landing page (would need the memo in the fragment — a product
  call, and it makes the link carry user content).
- Creator sender tag on the claim event (blocked by the scanner's `from` check; needs a separate "on
  behalf of" meta type verified against `sender_hash`).
- Per-link memo > 59 bytes (would need the email bindings split out of the note into a second note,
  or a memo hash + off-chain body).
