---
title: Proving a PDF invoice
---

# Proving a PDF invoice

The plan for taking an invoice whose total and account exist only inside an attached PDF from extracted, to proven, to paid through Bridge, in one atomic transaction. Written 2026-09-10. The numbers are measured unless marked otherwise; the file they come from is named beside each.

## Decisions

- **The total and the destination account are proven. The payee name and the invoice reference are read in the clear.** Payee and reference need word layout; the total and the account do not, and the layout is what the page circuit cannot afford (below).
- **Every rail.** The destination is an IBAN or a UK account number and sort code, whichever the invoice printed. The commitment already binds either (`payoutAttestation.ts::payoutDestinationHash`), and the invoice circuit already hashes either (`circuits/libs/destination`). The UK pair has no checksum, so its label has to survive the scan; the IBAN has mod-97 and does not need one.
- **One transaction.** Settlement is atomic. The transaction's recursive-verification budget is therefore the design constraint, not a detail.

## Where it stands

`packages/mail-extension/test/e2e/chain.ts` pins the two demo shapes:

```
printed:  signature PASS, invoice PASS, tree GAP, stream SKIP, pages SKIP, transfer PASS, payout PASS, join PASS
attached: signature PASS, invoice PASS, tree GAP, stream PASS, pages PASS, transfer PASS, payout PASS, join GAP
```

`attached` is the target. The tree proves over its base64 leaves and reads nothing from them, because a region provably in the base64 alphabet holds no candidate figure (`src/prove/tree/TOPOLOGY.md`); the `stream` and `pages` steps are two of the three attachment seams closed end to end on the demo message: the base64 leaf publishes `decoded_commit` over the window holding the PDF's content stream, the inflate proof publishes the same value over the same bytes, and the two are equal, with the window, the offset and `closed` all agreeing; the page leaf then proves over the inflated plaintext, reads the invoice's three figures with the total among them, and leaves the content sponge exactly where the inflate proof left it (2026-09-10, `test/e2e/chain.ts`).

The same chain over real documents (`E2E_PDF`, a producer's PDF under the harness key): Harbour Freight proves 5 body leaves in 207 s and all 9 page leaves in 338 s, reads 7 figures with the total the largest, joins page 1's 1,380-byte stream at decoded offset 966 of chunk 1, and names page 2's as the second stream one window cannot carry. A react-pdf invoice of 14 KB proves its stream seam and reads its 5 figures, but its content stream is 14,627 bytes for 400 characters of text, 15 page leaves against the escrow's 12: a hybrid-tree invoice.

Everything the PDF work needs to join to is built: the leaf tree with the planner cut at the attachment, the escrow's attachment join (`invoice_escrow::attachment`, 22 tests), the DKIM verification at deposit, the Bridge payout with the double-SHA signature and the all-rail commitment, the inflate lane and the page lane both proving real Harbour Freight pages in Node, and the capsule layout on this side (`attachmentCapsules`, `pdfInvoiceDepositArgs`). What is not built is the objects lane in a shape that fits a leaf, and the assembly that hands all three lanes' proofs to `deposit_with_pdf_invoice`, which is what flips `tree` to PASS.

## The budget

Measured on real client-proved `deposit_with_invoice` transactions, 2026-09-10 (`circuits/invoiceTree/ECCVM.md`): **the ECCVM binds, at 6,816 fixed rows plus 1,276 ± 12 per recursive verification against its fixed 32,768.** One batch of eleven proves (21,356 rows); a second batch does not (35,832). The goblin op queue, which the earlier estimate of about 33 leaves reasoned from, admits three batches and was never the limit.

So the transaction holds **11 leaf verifications as batched today, and at most about 19 in one wider batch** (20 is a coin toss, 21 never). Everything past that is the hybrid tree below, or two transactions, which the atomic-settlement decision rules out.

A leaf proves in a browser under 1,800,718 gates (one wasm linear memory) and not at 2,001,453.

## The cost, and the one change that makes it fit

`circuits/pdfText` reads a page's content stream and publishes its text. Measured in its own `lib.nr`: **2,371 gates a content byte**, exactly linear, over 43,646 fixed. The three measured corpus invoices carry 7,763, 22,536 and 49,575 inflated content bytes. The text those streams draw is 800 to 1,500 characters; the cost is the stream, not the text.

Of the 2,371, roughly 925 to 1,000 a byte is the pen: displacements, the gap threshold, the range bound, the text matrix. The pen produces readable text with word separators. A currency figure and an account number do not need layout; they need the glyph-to-byte mapping for digits, separators and currency marks. The file's own ablation measures the slope without the pen at **1,371**. Inflate adds 74 (`circuits/inflate/bin/src/main.nr`).

With the envelope leaves the tree already needs (base64 coverage, at 13,184 bytes a slot), plus one inflate proof and one objects proof each:

| invoice | envelope | page leaves at 992 B | inflate + objects | total | in 18 |
| --- | --- | --- | --- | --- | --- |
| Harbour Freight (4,683 + 3,080 B, 2 pages) | 5 | 5 + 4 | 2 + 1 | 17 | yes |
| the Lexware invoice (22,536 B) | 8 | 23 | 1 + 1 | 33 | no |
| the Xero invoice (49,575 B) | 18 | 50 | 1 + 1 | 70 | no |

Measured at the page leaf's 992 owned bytes (1,711,080 gates, `5347c4b77`): Harbour Freight fits one batch of 18 with one slot spare, and only because each of its two streams is one inflate proof. Every other target needs the hybrid tree to fold page leaves in the browser first.

## The pieces

**1. The pay page onto Bridge.** Done (`2a04f2333`, `4ac974a39`, `20958d470`, `4a02e389c`, `1e06d87d3`). The page proves the payout half with the double digest and shows the join. The service files the page's own reading of the PDF when the text parts name no total, the letterhead address rides with it, the payee over the account block is filed as the holder, and an invoice Bridge cannot file is refused with the reason rather than routed to a wallet: every payment funds from USDC on Ethereum through Bridge.

**2. The ECCVM measurement.** Done (`circuits/invoiceTree/ECCVM.md`): 6,816 fixed rows plus 1,276 a verification against 32,768, so 11 as batched and about 19 in one batch. `INVOICE_BATCH` is 18 and the tree is one fold call.

**3. The figure scan without the pen.** Built (`7c9c3a558`, `5347c4b77`): `pdfText/page_figures` at 992 owned bytes, 1,711,080 gates, with the body sweeps generic over window width so the body leaves are unchanged to the gate, and a word separator owed by the positioning operators. The circuit's own tokeniser runs in TypeScript (`src/prove/page/figures.ts`, `0106e0a51`, `cb668f589`). Three findings from running it over 263 corpus PDFs are fixed (`3e7d26970`): a NUL inside a literal string is a byte and the sealed end is a position; a glyph row is a range, so an identity `bfrange` costs no rows and the corpus's worst page needs 262 of `MAX_GLYPH_ROWS = 512`; a font name is a whole field of up to 31 bytes, and a `Tf` naming a font the table does not hold refuses the page. The leaf is 1,770,508 gates after them, 30,210 under the wall. Corpus agreement with the reader: glyphs 261/263, destinations 251/263, candidate sets 183/263, and 260/263 documents inside every bound; the remaining gap is producers that place every glyph with its own move (Xero, Lexware), which only a pen separates.

**4. The font lane.** Built inside the objects lane (`pdfText/libs/objects`): the walk from the trailer to the glyph table and the page list, publishing `fonts_commit` and `pages_commit`, with the corpus survey and the bounds in its README. Harbour Freight needs two WinAnsi Type1 fonts and no rows. The whole-document circuit is several leaves in size; the per-object fold that fits one leaf is what is open.

**5. The joins.** Two of three close end to end on the demo message (`1e5e769f2`, `d62b9c63d`): the base64 leaf decodes its chunk and commits to the stream's window (1,637,843 gates at 13,184 characters), the inflate proof publishes the same commitment over the same bytes plus the content sponge over the plaintext (1,538,582 gates at a 24,576-byte window), and the page leaves chain that sponge from `CONTENT_SEED` to the inflate proof's state, each seam checked by `join_attachment`'s rules in TypeScript and in the escrow (`invoice_escrow::attachment`, 22 tests). The capsule layout (`attachmentCapsules`, `pdfInvoiceDepositArgs`) and the registry width (`f1b573895`, eight roles) are in place. Open: the objects seam, and the assembly that proves all three lanes and hands them to `deposit_with_pdf_invoice`, which is what flips `attached` to `tree: PASS`.

Proved in Node (`packages/mail-extension/test/inflate/prove.test.ts`, behind `PROVE=1`): both of Harbour Freight's content streams through the compiled `inflate` bin at its shipped bounds (`C_MAX` 4,096, `P_MAX` 24,576, 4,096 tokens, 2 blocks). Page 1 is 1,380 compressed bytes at decoded offset 1,005 inflating to 4,683 (1,186 tokens); page 2 is 931 at 27,934 inflating to 3,080 (783 tokens). Each proof is 410 fields, `LEAF_PROOF_SIZE`, verifies, and its `InflateClaim` reads back equal to the TypeScript mirror's `decoded_commit` and `content_absorb` over the same bytes (`src/prove/inflate/claim.ts`, pinned to the Noir crate's own test value and to a claim the compiled circuit returned). bb.js in Node, 192 threads: execute 8.1 s and prove 10.7 s for page 1, 7.6 s and 9.7 s for page 2, verify 4.3 s each. The artifacts ship as `inflate/artifacts/inflate.json.gz` (9.3 MiB) and `pdfText/artifacts/page_figures.json.gz` (17.2 MiB), and `test/circuitArchive.test.ts` holds the mirror's bounds to the bin's ABI and both return widths to the escrow's reader. Two things the numbers say about the seam. The base64 leaf names its window by an offset into its own chunk's decoded bytes and the inflate proof by an offset into the attachment, and `join_attachment` asserts the two equal, so they agree only where a chunk's first decoded byte is the attachment's: page 2's stream is at 27,934 in the file and 5,119 in its chunk. And with a 270-byte MIME head the planner sweeps the first 5,120 body bytes, so page 1's stream at decoded 1,005..2,385 falls in bytes no base64 leaf decodes and has no window to join to, while page 2's fits one 4,096-byte window inside the third base64 chunk.

The planner now cuts the sweep at the next SHA block after a base64 run worth a leaf begins (`d71e3f7b7`), so the attachment's first bytes sit in a leaf that decodes them: on the demo message the plan is `sweep 320, base64 5952, final 204` and the content stream lands in the base64 chunk at decoded offset 343. An interior leaf owns any whole number of blocks up to 5,120, which costs it 110,500 gates (1,732,765, under the wall). `locateDecoded` (`src/prove/tree/decoded.ts`) maps an attachment offset into the chunk's decoded frame, which is the frame both the leaf and the inflate proof publish.

**One stream per body is the remaining shape limit.** The claim carries one decoded window and `fold` refuses two, so a two-page invoice whose streams sit in two chunks cannot join both, and Harbour Freight is two pages. The design that lifts it is the candidate chain's: replace the three window fields with `decoded_chain_in/out`, a leaf with a window publishing `H(chain_in, commit, offset, len)` and every other leaf passing the chain through, and the escrow replaying the chain over the inflate claims it is handed in body order, matching each page's final content state to an inflate proof's `content_commit`. Two fields instead of three, any number of streams, and no leaf grows. Not built; the single-stream join is what the e2e proves today.

**6. The objects lane.** Built as one circuit that walks the whole document (`pdfText/libs/objects`, Lane E), so every check exists and is tested, at a size no single leaf holds; its cost table and the per-object fold are what it owes. Harbour Freight's second page makes the page fold load-bearing: a dropped page is a fold that does not close.

## The hybrid tree

Needed for every target but the smallest, on the measured budget. An Ultra circuit verifying UltraHonk proofs costs gates, not goblin ops, so joins proved in the browser do not spend the transaction's budget. `invoiceTree/node` and `invoiceTree/root` existed until `3d37384b1` and are intact at `dbefcd73f`; the join measured 1,430,157 gates for two children, under the wall, and three children do not fit. Ultra joins in the browser only as far as needed to bring the root count under the transaction's budget, and the Mega escrow verifies the roots. Each join reduces the count by one at about 1.43M gates of browser time.

## What is left

The objects fold in a leaf-sized shape, then its seam in the e2e beside the other two; the assembly that admits the six keys in the registry, proves the leaves and the three lanes, and submits `deposit_with_pdf_invoice` with its capsules on the sandbox, which flips `tree` to PASS on the one-page demo; the decoded-window chain, so Harbour Freight's two streams join; and the hybrid tree for every corpus invoice past 18 slots.

## The payout's amount

Written 2026-09-11. The payout attestation now publishes what the payee receives beside where it goes: `payoutAttest` reads the `amount` and `currency` of the one `destination` object out of the bytes Bridge signed and publishes them as `destination_minor` (minor units at two places) and `destination_currency` (the ISO-4217 code packed big-endian), the way the invoice leaves publish a figure. Under a fixed output that is the invoiced figure in the invoice's currency whatever funded the transfer: a payer who funds six dollars of USDC against a five-euro invoice has a proof that the payee receives five euros. The read is one level of nesting on the same uniqueness rule as the address: `"destination":` must occur once in the signed preimage, the object after it is flat (`{` to the first `}`, no `{` between), and the two members are the first such keys inside it, which is what keeps the event's top-level `"amount":` (the funding side) from being read as the payee's. Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807: 368,945 gates at `SIGNED_MAX_LEN = 2048`, against 317,816 before, with the same 458-field proof and 115-field key. The pay page and the e2e hold the two values to the invoice's (`mail-extension/src/pay/join.ts`): the amount to the leaves' `max_minor` where they published one, to the page proof's largest figure where the PDF lanes closed, and to the total as read where neither did; the currency to the one the reader offered, since no proof on the invoice side publishes one before the escrow's scorer runs.

**What `deposit_with_invoice` publishes today.** `invoice_escrow::finalize` returns an `InvoiceClaim` with `amount` and `currency` from `score::pick` over the replayed candidate records, and `iban_hash` from `invoice_destination::finalize` over the leaves' `dest` (`circuits/invoiceTree/libs/escrow/src/lib.nr`). `deposit_with_invoice` holds `amount` to the funded `u128` through `assert_invoice_funding` and writes the escrow note; `currency` and `iban_hash` are computed and not compared to anything on chain, because nothing on chain carries a value to compare them with. `deposit_with_pdf_invoice` publishes the same three out of `finalize_attached`, with the figures from the page lane.

**What a release that verified the payout attestation would compare.** Four equalities, all against values the escrow already holds or recomputes: the attestation's `commitment` to `H("eip/payout", the escrow's own intent id, invoice.iban_hash)`, so a transfer minted for another invoice to the same supplier cannot stand in; `iban_hash` to `invoice.iban_hash`; `destination_minor` to `invoice.amount` and `destination_currency` to `invoice.currency`, which is the amount binding the join makes in the browser today, made in circuit; and the recipient pinned to `deposit_address` with `deposit_address_hash` nullified, so one deposit address settles one invoice. `bridge_key_hash` goes to the registry at ROLE_PAYOUT like every other key. The comparison is a handful of field equalities; the cost is the verification.

**What it costs against the ECC budget.** One recursive verification, and the budget is spent. `ECCVM.md` measures 6,816 fixed rows plus 1,276 ± 12 per recursive verification against the fixed 32,768, so 19 verifications in one transaction at the margin. `deposit_with_invoice` at `INVOICE_BATCH = 18` pays 18 whether or not the body fills them, leaving one slot, and the payout proof is a `noir-recursive` proof with the ZK commitments (458 fields against the leaves' 410), which the same file notes costs more rows per verification, not fewer; `deposit_with_pdf_invoice` is already 32 as built. So the attestation cannot be added to either deposit transaction as compiled. Three shapes fit it, none built: the release as its own transaction, which verifies one proof against the note's published `amount`, `currency` and `iban_hash` and is the natural home since the transfer exists only after the deposit (about 6,816 + 500 + 1,276 rows, comfortably inside); a narrower body fold of 17 slots with the payout slot beside it, which fits a text invoice and nothing with a PDF; or the hybrid tree, which is what every PDF invoice past Harbour Freight needs anyway, and which brings the root count down to where a payout slot is one of the 19. The design here changes the escrow's release and not its deposit, so it waits on the release path rather than on the tree; the escrow is unchanged by this note.

