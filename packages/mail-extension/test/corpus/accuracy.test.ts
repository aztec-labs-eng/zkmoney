/**
 * How often the reader returns the amount the invoice says is owed.
 *
 * On a document carrying EN 16931 XML there is no argument about the answer: BT-115
 * `DuePayableAmount` is what the buyer still owes, and it is NOT the grand total — on an invoice
 * with a prepayment the two are different numbers. This scores the reader against that, and against
 * BT-5 for the currency and BT-84 for the account.
 *
 * Three columns, never two. A refusal is not a wrong answer: declining to guess costs a payer a
 * manual entry, where returning the gross on an invoice that is mostly prepaid costs them the
 * difference. Adding the two together hides exactly the failure worth finding.
 *
 * The corpus is other people's invoices and carries their suppliers' bank details, so it is never
 * committed — `test/corpus/{web,invoices}`, gitignored, with the derived truth in `truth.json`
 * beside it. A checkout without one skips.
 *
 *   npx vitest run test/corpus/accuracy            # measure, print the baseline
 *   TRUTH_REFRESH=1 npx vitest run test/corpus/accuracy   # re-derive truth from the XML first
 *   CORPUS_VERBOSE=1 npx vitest run test/corpus/accuracy  # also name every refusal
 *
 * What it asserts is narrow on purpose. The corpus differs per machine and grows, so a fixed
 * accuracy threshold would be a number to edit rather than a property to hold. It asserts instead
 * that the harness is measuring something — that truth was found, and that the reader was actually
 * run — and it fails on the one thing that is always a defect whatever the corpus: an answer that
 * disagrees with the document's own currency. Accuracy is reported, not asserted; the baseline is
 * in the printed table.
 */

import { describe, expect, it } from "vitest"
import { corpusFiles, formatBaseline, measureCorpus } from "./lib/run"

const files = corpusFiles()

describe.skipIf(files.length === 0)("invoice reader accuracy", () => {
  it("scores every corpus PDF that carries authoritative XML", async () => {
    const rows = await measureCorpus(process.env.TRUTH_REFRESH === "1")
    console.log(`\n${formatBaseline(rows, process.env.CORPUS_VERBOSE === "1")}\n`)

    const known = rows.filter((r) => r.outcome !== "no-truth")
    expect(known.length, "no corpus PDF yielded an authoritative amount").toBeGreaterThan(0)

    // Truth that is silently empty measures nothing, and object shadowing is how it goes empty:
    // the embedded XML is there and the reader hands back nothing. Every record must carry both.
    for (const row of known) {
      expect(row.truth!.amount, `${row.file}: truth has no amount`).toBeTruthy()
      expect(row.truth!.currency, `${row.file}: truth has no currency`).toBeTruthy()
    }

    // A wrong denomination is a defect on any corpus: the document names its own currency and the
    // reader reads the same bytes. Unlike the amount, there is no ranking judgement to get wrong.
    const wrongCurrency = known.filter((r) => r.cause === "currency")
    expect(wrongCurrency.map((r) => r.file), "answered in a currency the document does not name").toEqual([])

    // A refusal must be a refusal, not a wrong answer wearing one. Anything the pipeline refused
    // has to have refused at a nameable stage.
    for (const row of known.filter((r) => r.outcome === "refused")) {
      expect(row.refusal, `${row.file}: refused with no stage`).toBeTruthy()
      expect(row.answer, `${row.file}: refused but still carries an answer`).toBeNull()
    }
  }, 900_000)

  it("reaches the embedded XML in PDFs that redefine an object number", async () => {
    const rows = await measureCorpus(false)
    const shadowed = rows.filter((r) => r.shadowed.length > 0 && r.outcome !== "no-truth")

    // The scan `src/invoice/pdfObjects.ts` uses lets the LAST definition of an object number win,
    // and a PDF embedding other PDFs carries their object headers as ordinary bytes. Truth here is
    // resolved through the cross-reference table instead, so these must yield an amount anyway.
    for (const row of shadowed) {
      expect(row.truth!.amount, `${row.file}: shadowed objects lost the truth`).toBeTruthy()
    }
    console.log(
      `\n${shadowed.length} authoritative PDFs redefine an object number and still yield truth ` +
        `through the cross-reference table\n`,
    )
  }, 900_000)
})
