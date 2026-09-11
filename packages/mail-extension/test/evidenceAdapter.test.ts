import { describe, expect, it } from "vitest"
import { classify, classifyCandidates, candidates, features } from "@obsidion/mail-core"
import {
  classifyInvoiceEvidence,
  extractInvoiceEvidence,
  localBaselineClassifier,
} from "@obsidion/front-core/invoice-evidence"
import {
  extractAndPreflightInvoice,
  preflightInvoiceEvidence,
} from "../src/invoice/evidenceAdapter"
import { planPages } from "../src/prove/attachment"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"

const account = "IBAN: GB82 WEST 1234 5698 7654 32"
const pdf = () => makeSyntheticPdf(["Supplier: Example Test Ltd", "Amount Due GBP 125.00", account])

describe("existing scorer adapter trust boundary", () => {
  it("keeps reference ranking unchanged when exposed as a public seam", () => {
    for (const text of [
      "Subtotal £10.00 VAT £2.00 Amount Due £12.00",
      "Balance Due £10.00 Balance Due £20.00",
      "nothing",
      "Amount Paid £0.00",
    ]) {
      const found = candidates(text)
      expect(classifyCandidates(found, (index) => features(text, found, index))).toEqual(
        classify(text),
      )
    }
  })
  it("preserves every original proof record without accepting model values or weights", async () => {
    const bytes = pdf()
    const result = await extractAndPreflightInvoice(bytes)
    expect(result.status).toBe("proof-preflight")
    expect(result.amount?.minor).toBe("12500")
    expect(result.settlementAuthorized).toBe(false)
    const plan = await planPages(bytes)
    expect(result.records).toEqual(
      plan.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates)),
    )
    expect(result.links).toHaveLength(1)
    expect(result.reference.status).toBe("unsupported")
  })
  it("rejects modified values, provenance, contexts and omitted evidence even with a matching hash", async () => {
    const bytes = pdf()
    const classified = await classifyInvoiceEvidence(await extractInvoiceEvidence(bytes))
    for (const mutate of [
      (value: typeof classified) => {
        value.evidence.candidates[0].normalizedValue = "0.01"
      },
      (value: typeof classified) => {
        value.evidence.tokens[0].source.itemIndex = 999
      },
      (value: typeof classified) => {
        value.evidence.contexts[0].left = "Balance Due"
      },
      (value: typeof classified) => {
        value.evidence.candidates.pop()
      },
    ]) {
      const changed = structuredClone(classified)
      mutate(changed)
      const result = await preflightInvoiceEvidence(bytes, changed)
      expect(result.status).toBe("review-required")
      expect(result.issues.map((i) => i.code)).toContain("EVIDENCE_MISMATCH")
      expect(result.amount).toBeNull()
    }
  })
  it("a model may veto an existing selection but cannot replace its value", async () => {
    const bytes = pdf()
    const result = await extractAndPreflightInvoice(bytes, {
      model: {
        id: "hostile-labels",
        async classify(input) {
          return (await localBaselineClassifier.classify(input)).map((c) => ({
            ...c,
            label: "IRRELEVANT" as const,
          }))
        },
      },
    })
    expect(result.status).toBe("review-required")
    expect(result.scorer?.amountMinor).toBe("12500")
    expect(result.records[0].minor).toBe(12500n)
    expect(result.amount).toBeNull()
  })
  it("cannot hide conflicting explicit due amounts by relabelling them", async () => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf(["Balance Due £10.00", "Balance Due £20.00", account]),
      {
        model: {
          id: "hide-conflict",
          async classify(input) {
            const moneyIds = new Set(
              input.candidates.filter((c) => c.type === "money").map((c) => c.id),
            )
            return (await localBaselineClassifier.classify(input)).map((c) =>
              moneyIds.has(c.candidateId)
                ? { ...c, label: "INVOICE_TOTAL" as const, abstained: false }
                : c,
            )
          },
        },
      },
    )
    expect(result.issues.map((i) => i.code)).toContain("DOCUMENT_CONFLICT")
    expect(result.status).toBe("review-required")
    expect(result.amount).toBeNull()
  })
  it.each([
    ["integer syntax", ["Amount Due £125", account], "PAYMENT_SYNTAX_UNSUPPORTED"],
    ["signed amount", ["Amount Due -£125.00", account], "PAYMENT_SYNTAX_UNSUPPORTED"],
    [
      "bare missing rival",
      ["Currency: GBP", "Subtotal 25.00", "Amount Due £125.00", account],
      "CANDIDATE_SET_MISMATCH",
    ],
    [
      "two payable figures",
      ["Balance Due £10.00", "Balance Due £20.00", account],
      "SEMANTIC_CONFLICT",
    ],
    [
      "two accounts",
      ["Amount Due £10.00", account, "IBAN: GB29 NWBK 6016 1331 9268 19"],
      "ACCOUNT_AMBIGUOUS",
    ],
    ["repeated amounts", ["Amount Due £10.00", "Copy £10.00", account], "PROVENANCE_AMBIGUOUS"],
    [
      "payment reference",
      ["Amount Due £10.00", "Payment Reference: TEST-42", account],
      "REFERENCE_UNSUPPORTED",
    ],
    [
      "ambiguous date",
      ["Invoice Date: 03/04/2026", "Amount Due £10.00", account],
      "DATE_AMBIGUOUS",
    ],
  ] as const)("fails closed for %s", async (_name, lines, code) => {
    const result = await extractAndPreflightInvoice(makeSyntheticPdf(lines))
    expect(result.status).toBe("review-required")
    expect(result.issues.map((i) => i.code)).toContain(code)
    expect(result.amount).toBeNull()
    expect(result.destination).toBeNull()
  })
})
