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
printed:  signature PASS, invoice PASS, tree GAP, transfer PASS, payout PASS, join PASS
attached: signature PASS, invoice PASS, tree GAP, transfer PASS, payout PASS, join GAP
```

`attached` is the target. Its comment: "The tree proves over it and reads nothing out of it, because its signed bytes are base64 and no leaf decodes." That is deliberate: the base64 leaf costs 1,378,447 gates for 13,184 bytes precisely because a region provably in the base64 alphabet holds no candidate figure (`src/prove/tree/TOPOLOGY.md`). The tree covers the PDF's bytes and reads nothing from them.

Everything the PDF work needs to join to is built and measured: the leaf tree, the escrow fold in batches of eleven across one transaction, the DKIM verification at deposit, the Bridge payout with the double-SHA signature and the all-rail commitment, and a backend e2e that is green 7/7. What is not built is any lane that reads inside an attachment, and the joins between the lanes that would.

## The budget

The ceiling is the goblin ECC op queue, shared by every circuit in one transaction: 3,758 usable ops, 79 per recursive verification, **about 33 leaves per transaction** (`TOPOLOGY.md`, measured as `863 = 79 × 11 − 6` off a fold call's `ecc_op` block). The ECCVM's fixed 32,768 rows may bind sooner, **possibly as low as 12**, and that number is unmeasured.

A leaf proves in a browser under 1,800,718 gates (one wasm linear memory) and not at 2,001,453.

## The cost, and the one change that makes it fit

`circuits/pdfText` reads a page's content stream and publishes its text. Measured in its own `lib.nr`: **2,371 gates a content byte**, exactly linear, over 43,646 fixed. The three measured corpus invoices carry 7,763, 22,536 and 49,575 inflated content bytes. The text those streams draw is 800 to 1,500 characters; the cost is the stream, not the text.

Of the 2,371, roughly 925 to 1,000 a byte is the pen: displacements, the gap threshold, the range bound, the text matrix. The pen produces readable text with word separators. A currency figure and an account number do not need layout; they need the glyph-to-byte mapping for digits, separators and currency marks. The file's own ablation measures the slope without the pen at **1,371**. Inflate adds 74 (`circuits/inflate/bin/src/main.nr`).

With the envelope leaves the tree already needs (base64 coverage, at 13,184 bytes a slot):

| invoice | envelope leaves | content leaves at 1,445 g/B | total | under 33 | under 12 |
| --- | --- | --- | --- | --- | --- |
| Telcom (7,763 B, 2 pages) | 5 | 7 | 12 | yes | just |
| RE0512 (22,536 B) | 8 | 19 | 27 | yes | no |
| INV20021 (49,575 B) | 18 | 40 | 58 | no | no |

At the full 2,445 the same three are 16, 39 and 86, and only the first fits.

## The pieces

**1. The pay page onto Bridge.** Half a day, no dependencies. `circuitSource.ts` still points `payout` at `duePayoutAttest`; the Bridge artifact is built at `payoutAttest/artifacts/payoutAttest.json.gz`. Needs a browser-side verifier with the double digest (the RSA primitive is in `src/prove/tree/dkim.ts`), `join.ts` without the amount and currency the Bridge circuit does not publish, and the covers list rebuilt from what the proof on screen established rather than from static copy. Do first, because the page currently says things that are not true.

**2. The ECCVM measurement.** Half a day. One real transaction proved with bb verbose logging, reading `Num rows in the ECCVM` against a known op count. Decides whether this is a 33-leaf world or a 12-leaf one, and the design below changes at the statement level if it is 12. Do before writing a circuit.

**3. The figure scan without the pen.** A week, and the risk. A second entry point in `circuits/pdfText` that keeps tokenisation, `Tf`, glyph decode and the show operators, drops the coordinate pen, and emits a word separator at every show-operator boundary and at any intra-`TJ` kern past a threshold. That keeps a label beside its value and separates table cells without tracking position. Measure at 128, 256 and 384 bytes as `lib.nr` did; the slope has to land near 1,371 or the leaf counts above do not hold. Then the candidate sweep and the destination scan over the drawn bytes, which are the ones `zkEmail` already runs over text.

**4. The font lane.** Three to four days. `font::table_commit` binds the table but not its honesty: a prover presenting an empty table reads digits through WinAnsi as control characters and the invoice appears to print no total. The lane owes that the table IS `/ToUnicode`, then `/Differences`, then WinAnsi, for every font the page's `/Resources` names. Without it the scan is unsound, not merely incomplete.

**5. The joins.** Two to three days once the lanes exist. Four commit equalities: base64 leaf to inflate over the decoded bytes, inflate to page over `content_commit`, page to font over `fonts_commit`, page to classifier over `text_commit`. The base64 leaf grows a decode and a commit; today it proves alphabet membership only. Then the folded claim into the leaf tree so the escrow sees a total and a destination that came out of a PDF, and `attached` flips to `tree: PASS`.

**6. The page lane.** Three days, and the piece most likely to be underestimated: it needs a PDF object parser in circuit, which does not exist. One page claim per page of the catalog's page tree, folded so a dropped page is a fold that does not close. Telcom's second page makes it load-bearing. Last, because a one-page proof is the demo and pieces 3 to 5 are what make it sound.

## If the budget is 12

The hybrid tree. An Ultra circuit verifying UltraHonk proofs costs gates, not goblin ops, so joins proved in the browser do not spend the transaction's budget. `invoiceTree/node` and `invoiceTree/root` existed until `3d37384b1` and are intact at `dbefcd73f`; the join measured 1,430,157 gates for two children, under the wall, and three children do not fit. Ultra joins in the browser only as far as needed to bring the root count under the transaction's budget, and the Mega escrow verifies the roots. Each join reduces the count by one at about 1.43M gates of browser time.

## Order

1, 2, 3, 4, 5, then 6. Roughly three weeks. Piece 3 carries the risk and is measured before it is designed further.
