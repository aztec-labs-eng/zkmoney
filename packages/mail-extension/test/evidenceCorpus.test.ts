import { describe, expect, it } from "vitest"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  decimalKey,
  evaluateCorpus,
  safeMeasurement,
  summarize,
} from "../scripts/evaluate-invoice-corpus.mjs"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"

const truth = {
  amount: "123.45",
  currency: "GBP",
  payee: "GB82WEST12345698765432",
  origin: "manual",
}
const classified = {
  evidence: {
    candidates: [
      { id: 0, type: "money", normalizedValue: "123.45", rawValue: "PRIVATE AMOUNT" },
      { id: 1, type: "currency", normalizedValue: "GBP", rawValue: "PRIVATE CURRENCY" },
      { id: 2, type: "iban", normalizedValue: truth.payee, rawValue: "PRIVATE ACCOUNT" },
    ],
    issues: [],
    pages: [{ page: 1 }],
    tokens: [{ text: "PRIVATE TEXT" }],
  },
  classifications: [{ candidateId: 0, label: "AMOUNT_DUE", abstained: false }],
}

const result = {
  status: "proof-preflight",
  classified,
  issues: [],
  scorer: { amountMinor: "12345", currency: "GBP" },
  amount: { minor: "12345", currency: "GBP" },
  destination: { kind: "iban", value: truth.payee },
  settlementAuthorized: false,
}

describe("local corpus evaluation", () => {
  it("compares exact decimal strings without rounding through floating point", () => {
    expect(decimalKey("000123.4500")).toBe("123.45")
    expect(decimalKey("999999999999999999.99")).toBe("999999999999999999.99")
    expect(decimalKey("-0.00")).toBe("0")
    expect(decimalKey("-12.3400")).toBe("-12.34")
    expect(decimalKey("1,234.56")).toBeNull()
  })

  it("removes all document values and counts known-value support separately from selection", () => {
    const row = safeMeasurement(result, truth)
    expect(row).toMatchObject({
      amountValuePresent: true,
      currencyValuePresent: true,
      ibanValuePresent: true,
      payableLabelPresent: true,
      rawAmount: "match",
      finalAmount: "match",
      finalIban: "match",
    })
    const output = JSON.stringify(row)
    expect(output).not.toContain("123.45")
    expect(output).not.toContain("12345")
    expect(output).not.toContain(truth.payee)
    expect(output).not.toContain("PRIVATE")
    const maliciousOrigin = safeMeasurement(result, { ...truth, origin: "PRIVATE NAME OR PATH" })
    expect(maliciousOrigin.origin).toBe("other")
    expect(JSON.stringify(summarize([maliciousOrigin]))).not.toContain("PRIVATE")
  })

  it("keeps wrong selections, refusals and unlabelled documents distinct", () => {
    const wrong = safeMeasurement({ ...result, amount: { minor: "23456", currency: "GBP" } }, truth)
    const refused = safeMeasurement(
      { ...result, status: "review-required", amount: null, destination: null },
      truth,
    )
    const unknown = safeMeasurement(result, undefined)
    const failed = safeMeasurement(null, truth, "TIMEOUT")
    const summary = summarize([wrong, refused, unknown, failed])
    expect(summary.finalPreflightAmount).toEqual({
      match: 0,
      mismatch: 1,
      refused: 2,
      unlabelled: 1,
    })
    expect(summary.knownValuePresence.amount).toEqual({ present: 2, labelled: 3 })
    expect(summary.errors).toEqual({ TIMEOUT: 1 })
    expect(summary.settlementAuthorizations).toBe(0)
  })

  it("runs the actual extractor in a bounded worker using an explicitly selected synthetic corpus", async () => {
    const directory = await mkdtemp(join(tmpdir(), "synthetic-invoice-evaluation-"))
    const filename = "private-name-must-not-appear.pdf"
    try {
      await writeFile(
        join(directory, filename),
        makeSyntheticPdf([
          "Synthetic Example Ltd",
          "Amount Due GBP 123.45",
          "IBAN: GB82 WEST 1234 5698 7654 32",
        ]),
      )
      await writeFile(
        join(directory, "truth.json"),
        JSON.stringify({ version: 1, records: { [filename]: truth } }),
      )
      const summary = await evaluateCorpus({ corpus: directory, concurrency: 1, timeoutMs: 30_000 })
      expect(summary.documents).toBe(1)
      expect(summary.extraction.completed).toBe(1)
      expect(summary.knownValuePresence.amount).toEqual({ present: 1, labelled: 1 })
      expect(summary.occurrenceCandidateRecall).toBeNull()
      expect(summary.fieldClassificationAccuracy).toBeNull()
      expect(JSON.stringify(summary)).not.toContain(filename)
      expect(JSON.stringify(summary)).not.toContain(truth.payee)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 35_000)
})
