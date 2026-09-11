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
  it("preflights decimal-comma evidence through unchanged existing proof records", async () => {
    const bytes = makeSyntheticPdf(["Amount Due EUR 123,45", account])
    const result = await extractAndPreflightInvoice(bytes)
    expect(result.status).toBe("proof-preflight")
    expect(result.amount).toMatchObject({ minor: "12345", currency: "EUR" })
    expect(result.scorer).toMatchObject({ amountMinor: "12345", currency: "EUR" })
    const plan = await planPages(bytes)
    expect(result.records).toEqual(
      plan.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates)),
    )
    expect(result.settlementAuthorized).toBe(false)
  })
  it.each(["GBP 1,234", "EUR 1.234"])("refuses ambiguous separator evidence: %s", async (value) => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf([`Amount Due ${value}`, account]),
    )
    expect(result.status).toBe("review-required")
    expect(result.issues.map((issue) => issue.code)).toContain("DOCUMENT_CONFLICT")
    expect(result.amount).toBeNull()
    expect(result.destination).toBeNull()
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
    ["right-hand labels", ["£10.00 Balance Due", "£20.00 Balance Due"]],
    ["labels above", ["Balance Due", "£10.00", "Balance Due", "£20.00"]],
    ["descriptive labels above", ["Current Balance Due (GBP)", "£10.00", "Balance Due", "£20.00"]],
    ["other payable vocabulary", ["£10.00 Net Payable", "£20.00 Remaining Balance"]],
    ["mixed label positions", ["£10.00 Balance Due", "Amount Due £20.00"]],
    ["multiple figures on a labelled row", ["Balance Due £10.00 or £20.00"]],
  ] as const)("cannot hide conflicting due amounts with %s", async (_name, lines) => {
    const result = await extractAndPreflightInvoice(makeSyntheticPdf([...lines, account]), {
      model: {
        id: "hide-payable-evidence",
        async classify(input) {
          const money = new Map(
            input.candidates.filter((c) => c.type === "money").map((c) => [c.id, c]),
          )
          return (await localBaselineClassifier.classify(input)).map((c) => {
            const candidate = money.get(c.candidateId)
            return candidate
              ? {
                  ...c,
                  label:
                    candidate.normalizedValue === "20.00"
                      ? ("BALANCE_DUE" as const)
                      : ("OTHER_AMOUNT" as const),
                  abstained: false,
                }
              : c
          })
        },
      },
    })
    expect(result.issues.map((issue) => issue.code)).toContain("DOCUMENT_CONFLICT")
    expect(result.status).toBe("review-required")
    expect(result.amount).toBeNull()
    expect(result.destination).toBeNull()
  })
  it.each([
    "Payment ref: TEST-42",
    "Remittance Ref. TEST-42",
    "Reference: TEST-42",
    "Reference TEST-42",
    "Ref: TEST-42",
    "Ref TEST-42",
    "Ref.",
  ])("cannot hide an unprovable reference by relabelling it: %s", async (reference) => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf(["Amount Due GBP 125.00", reference, account]),
      {
        model: {
          id: "hide-payment-reference",
          async classify(input) {
            const referenceIds = new Set(
              input.candidates
                .filter((candidate) => candidate.type === "reference")
                .map((c) => c.id),
            )
            return (await localBaselineClassifier.classify(input)).map((classification) =>
              referenceIds.has(classification.candidateId)
                ? { ...classification, label: "OTHER_REFERENCE" as const, abstained: false }
                : classification,
            )
          },
        },
      },
    )
    expect(result.issues.map((issue) => issue.code)).toContain("REFERENCE_UNSUPPORTED")
    expect(result.status).toBe("review-required")
    expect(result.scorer?.amountMinor).toBe("12500")
    expect(result.amount).toBeNull()
    expect(result.destination).toBeNull()
    expect(result.settlementAuthorized).toBe(false)
  })
  it("keeps an invoice number advisory when the invoice names no reference", async () => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf(["Invoice Number: INV-SYN-2042", "Amount Due GBP 125.00", account]),
    )
    expect(result.issues).toEqual([])
    expect(result.status).toBe("proof-preflight")
    expect(result.amount?.minor).toBe("12500")
    expect(result.reference.status).toBe("unsupported")
  })
  it("does not apply a previous payable row's label to the next row", async () => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf(["Balance Due £125.00", "Tax £20.00", account]),
    )
    expect(result.status).toBe("proof-preflight")
    expect(result.amount?.minor).toBe("12500")
    expect(result.issues).toEqual([])
  })
  it("keeps wrapped IBAN fragments out of the money and competing bank sets", async () => {
    const result = await extractAndPreflightInvoice(
      makeSyntheticPdf(["Amount Due £125.00", "IBAN: GB82 WEST 1234", "5698 7654 32"]),
    )
    const iban = result.classified.evidence.candidates.find((c) => c.type === "iban")
    expect(iban?.normalizedValue).toBe("GB82WEST12345698765432")
    expect(iban?.spans).toHaveLength(2)
    expect(result.issues.map((issue) => issue.code)).not.toContain("PAYMENT_SYNTAX_UNSUPPORTED")
    expect(result.issues.map((issue) => issue.code)).not.toContain("ACCOUNT_AMBIGUOUS")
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
