# Invoice reader accuracy harness

Measures how often the reader returns the amount an invoice says is owed, against the invoice's own EN 16931 XML.

On a document that carries that XML there is nothing to argue about: **BT-115 `DuePayableAmount` is what the buyer still owes, and it is not the grand total.** On an invoice with a prepayment the two are different numbers, and returning the second is not a near miss — it is asking a payer for money they do not owe.

## Running it

```shell
cd packages/mail-extension
npx vitest run test/corpus/accuracy                    # measure, print the baseline
TRUTH_REFRESH=1 npx vitest run test/corpus/accuracy    # re-derive truth from the XML first
CORPUS_VERBOSE=1 npx vitest run test/corpus/accuracy   # also name every refusal
INVOICE_CORPUS=/path/to/pinned npx vitest run test/corpus/accuracy   # measure another corpus
```

The corpus is `test/corpus/{web,invoices}`. It is never committed — these are other people's invoices and carry their suppliers' bank details — so a checkout without one skips rather than failing.

**Pin the corpus before quoting a number.** It is fetched, not reviewed, and it grows. A baseline is only comparable against another run over the same files, so point `INVOICE_CORPUS` at a snapshot when the number is going to be written down.

## Three columns, never two

A refusal is not a wrong answer. Declining to guess costs a payer a manual entry; returning the gross on an invoice that is mostly prepaid costs them the difference. `match`, `mismatch` and `refused` stay apart, and mismatches are further split by cause — `prepayment`, `label`, `unreadable`, `currency` — because those want different fixes.

## Two levels, because two numbers get quoted

The report scores the same corpus twice, and the difference between them is entirely two gates in `src/invoice/total.ts`:

- **the classifier** — `classify()` alone. What a change to the model moves.
- **the pipeline** — past the glyph gate and `MIN_MARGIN`. What a payer is actually shown.

`classify()` returning non-null is a strictly larger set than the pipeline's answer, so quoting the first as the reader's rate counts figures nobody will ever see. The report prints both and the stage-by-stage funnel between them. It also prints how many refusals hid a *wrong* pick: a refusal is not a save when the same model change that fixes the pick also removes the refusal.

## Truth

`truth.json`, written beside the PDFs it describes and gitignored with them.

```jsonc
{
  "version": 1,
  "derivedAt": "…",
  "records": {
    "web/some-invoice.pdf": {
      "amount": "470.15",      // BT-115, what is still owed
      "currency": "EUR",       // BT-5
      "payee": "FR76…",        // BT-84, the IBAN
      "grandTotal": "671.15",  // BT-112, for telling a prepayment miss from any other kind
      "prepaid": "201.00",
      "origin": "xml"
    }
  }
}
```

Deriving it means opening every PDF and inflating its attachments, so it is cached; `TRUTH_REFRESH=1` re-derives.

**To extend the set by hand** — which is how a document with no embedded XML joins it — add a record with `"origin": "manual"`. Refreshing never overwrites those, and keeps them even if the file leaves the corpus.

Truth is read by `lib/truth.ts`, which parses the XML itself rather than calling `src/invoice/einvoice.ts`. A harness that derived truth from the code under measurement would only prove the code agrees with itself.

## The object-shadowing workaround

`src/invoice/pdfObjects.ts` finds objects by scanning for `N G obj` headers and lets the **last definition win**. A PDF/A-3 that embeds other PDFs carries their object headers as ordinary bytes, so a container's own `4 0 obj` is shadowed by a decoy inside an attachment. In `eis-zugferd21-en16931-reisekosten.pdf` the real XML stream is at offset 2702 and decoys sit at 20156 and 119426; the decoy wins and the embedded-file reader returns nothing at all.

Truth here is resolved through the cross-reference table instead (`lib/xref.ts`): `startxref` names the newest section, `/Prev` chains back through incremental updates, and the newest entry for an object number is authoritative — so a decoy nothing points at is unreachable. Classic `xref` tables and `/Type /XRef` streams are both read, including the `/XRefStm` hybrid, and an object whose header does not name the expected number is a miss rather than a wrong answer. Scanning survives only as a fallback for a damaged file, and a document that fell back says so.

This is a workaround for measurement, not the fix. The same bug is a **soundness** hole in the shipped reader — anyone who can append bytes to a PDF chooses which XML it sees — and closing that is a separate lane's job.

## What it asserts

Deliberately narrow. The corpus differs per machine and grows, so a fixed accuracy threshold would be a number to edit rather than a property to hold. The test asserts that the harness is measuring something (truth was found, the reader was run), that no answer disagrees with the document's own currency, that a refusal carries a nameable stage and no answer, and that a PDF redefining an object number still yields its truth. Accuracy is reported, not asserted.
