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

Everything the PDF work needs to join to is built: the leaf tree with the planner cut at the attachment, the escrow's attachment join (`invoice_escrow::attachment`, 22 tests), the DKIM verification at deposit, the Bridge payout with the double-SHA signature and the all-rail commitment, the inflate lane and the page lane both proving real Telcom pages in Node, and the capsule layout on this side (`attachmentCapsules`, `pdfInvoiceDepositArgs`). What is not built is the objects lane in a shape that fits a leaf, and the assembly that hands all three lanes' proofs to `deposit_with_pdf_invoice`, which is what flips `tree` to PASS.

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
| Telcom (4,683 + 3,080 B, 2 pages) | 5 | 5 + 4 | 2 + 1 | 17 | yes |
| RE0512 (22,536 B) | 8 | 23 | 1 + 1 | 33 | no |
| INV20021 (49,575 B) | 18 | 50 | 1 + 1 | 70 | no |

Measured at the page leaf's 992 owned bytes (1,711,080 gates, `5347c4b77`): Telcom fits one batch of 18 with one slot spare, and only because each of its two streams is one inflate proof. Every other target needs the hybrid tree to fold page leaves in the browser first.

## The pieces

**1. The pay page onto Bridge.** Half a day, no dependencies. `circuitSource.ts` still points `payout` at `duePayoutAttest`; the Bridge artifact is built at `payoutAttest/artifacts/payoutAttest.json.gz`. Needs a browser-side verifier with the double digest (the RSA primitive is in `src/prove/tree/dkim.ts`), `join.ts` without the amount and currency the Bridge circuit does not publish, and the covers list rebuilt from what the proof on screen established rather than from static copy. Do first, because the page currently says things that are not true.

**2. The ECCVM measurement.** Half a day. One real transaction proved with bb verbose logging, reading `Num rows in the ECCVM` against a known op count. Decides whether this is a 33-leaf world or a 12-leaf one, and the design below changes at the statement level if it is 12. Do before writing a circuit.

**3. The figure scan without the pen.** A week, and the risk. A second entry point in `circuits/pdfText` that keeps tokenisation, `Tf`, glyph decode and the show operators, drops the coordinate pen, and emits a word separator at every show-operator boundary and at any intra-`TJ` kern past a threshold. That keeps a label beside its value and separates table cells without tracking position. Measure at 128, 256 and 384 bytes as `lib.nr` did; the slope has to land near 1,371 or the leaf counts above do not hold. Then the candidate sweep and the destination scan over the drawn bytes, which are the ones `zkEmail` already runs over text.

**4. The font lane.** Three to four days. `font::table_commit` binds the table but not its honesty: a prover presenting an empty table reads digits through WinAnsi as control characters and the invoice appears to print no total. The lane owes that the table IS `/ToUnicode`, then `/Differences`, then WinAnsi, for every font the page's `/Resources` names. Without it the scan is unsound, not merely incomplete.

**5. The joins.** The first two are built and proved on a real file (`39a18164a`, `c11203fee`): the base64 leaf decodes its chunk and commits to the stream's window (1,637,843 gates at 13,184 characters, under the wall; a window is named by `decoded_offset`/`decoded_len` and the planner supplies `head_skip` for a chunk that starts mid-quartet), and the inflate proof publishes the same commitment over the same bytes plus a chained `content_absorb` state over the plaintext (1,538,582 gates at a 24,576-byte plaintext window, which holds RE0512). On Telcom the two commitments are equal. The page leaves chain the same sponge from `CONTENT_SEED`; the escrow holds the first to the seed and the last to the inflate proof's state (`invoice_escrow::attachment`). Then the folded claim into the leaf tree so the escrow sees a total and a destination that came out of a PDF, and `attached` flips to `tree: PASS`. Telcom's envelope is 5 leaves and its inflate proof 1, so 6 of the 18 slots are spent before a content leaf or the objects proof.

Proved in Node (`packages/mail-extension/test/inflate/prove.test.ts`, behind `PROVE=1`): both of Telcom's content streams through the compiled `inflate` bin at its shipped bounds (`C_MAX` 4,096, `P_MAX` 24,576, 4,096 tokens, 2 blocks). Page 1 is 1,380 compressed bytes at decoded offset 1,005 inflating to 4,683 (1,186 tokens); page 2 is 931 at 27,934 inflating to 3,080 (783 tokens). Each proof is 410 fields, `LEAF_PROOF_SIZE`, verifies, and its `InflateClaim` reads back equal to the TypeScript mirror's `decoded_commit` and `content_absorb` over the same bytes (`src/prove/inflate/claim.ts`, pinned to the Noir crate's own test value and to a claim the compiled circuit returned). bb.js in Node, 192 threads: execute 8.1 s and prove 10.7 s for page 1, 7.6 s and 9.7 s for page 2, verify 4.3 s each. The artifacts ship as `inflate/artifacts/inflate.json.gz` (9.3 MiB) and `pdfText/artifacts/page_figures.json.gz` (17.2 MiB), and `test/circuitArchive.test.ts` holds the mirror's bounds to the bin's ABI and both return widths to the escrow's reader. Two things the numbers say about the seam. The base64 leaf names its window by an offset into its own chunk's decoded bytes and the inflate proof by an offset into the attachment, and `join_attachment` asserts the two equal, so they agree only where a chunk's first decoded byte is the attachment's: page 2's stream is at 27,934 in the file and 5,119 in its chunk. And with a 270-byte MIME head the planner sweeps the first 5,120 body bytes, so page 1's stream at decoded 1,005..2,385 falls in bytes no base64 leaf decodes and has no window to join to, while page 2's fits one 4,096-byte window inside the third base64 chunk.

The planner now cuts the sweep at the next SHA block after a base64 run worth a leaf begins (`d71e3f7b7`), so the attachment's first bytes sit in a leaf that decodes them: on the demo message the plan is `sweep 320, base64 5952, final 204` and the content stream lands in the base64 chunk at decoded offset 343. An interior leaf owns any whole number of blocks up to 5,120, which costs it 110,500 gates (1,732,765, under the wall). `locateDecoded` (`src/prove/tree/decoded.ts`) maps an attachment offset into the chunk's decoded frame, which is the frame both the leaf and the inflate proof publish.

**One stream per body is the remaining shape limit.** The claim carries one decoded window and `fold` refuses two, so a two-page invoice whose streams sit in two chunks cannot join both, and Telcom is two pages. The design that lifts it is the candidate chain's: replace the three window fields with `decoded_chain_in/out`, a leaf with a window publishing `H(chain_in, commit, offset, len)` and every other leaf passing the chain through, and the escrow replaying the chain over the inflate claims it is handed in body order, matching each page's final content state to an inflate proof's `content_commit`. Two fields instead of three, any number of streams, and no leaf grows. Not built; the single-stream join is what the e2e proves today.

**6. The page lane.** Three days, and the piece most likely to be underestimated: it needs a PDF object parser in circuit, which does not exist. One page claim per page of the catalog's page tree, folded so a dropped page is a fold that does not close. Telcom's second page makes it load-bearing. Last, because a one-page proof is the demo and pieces 3 to 5 are what make it sound.

## The hybrid tree

Needed for every target but the smallest, on the measured budget. An Ultra circuit verifying UltraHonk proofs costs gates, not goblin ops, so joins proved in the browser do not spend the transaction's budget. `invoiceTree/node` and `invoiceTree/root` existed until `3d37384b1` and are intact at `dbefcd73f`; the join measured 1,430,157 gates for two children, under the wall, and three children do not fit. Ultra joins in the browser only as far as needed to bring the root count under the transaction's budget, and the Mega escrow verifies the roots. Each join reduces the count by one at about 1.43M gates of browser time.

## Order

1, 2, 3, 4, 5, then 6. Roughly three weeks. Piece 3 carries the risk and is measured before it is designed further.
