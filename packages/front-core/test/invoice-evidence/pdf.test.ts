// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  extractInvoiceEvidence,
  parseInvoicePdf,
  documentHash,
} from "../../src/invoice-evidence/index"
import { makeSyntheticPdf } from "./fixtures"

describe("PDF.js extraction boundaries", () => {
  it("retains exact document bytes and positioned source spans without detaching input", async () => {
    const bytes = makeSyntheticPdf(["Amount Due GBP 125.00"])
    const copy = bytes.slice()
    const parsed = await parseInvoicePdf(bytes)
    expect(bytes).toEqual(copy)
    expect(parsed.documentSha256).toBe(await documentHash(copy))
    expect(parsed.tokens.length).toBeGreaterThan(0)
    for (const token of parsed.tokens) {
      expect(token.x).toBeGreaterThanOrEqual(0)
      expect(token.y).toBeGreaterThanOrEqual(0)
      expect(token.x + token.width).toBeLessThanOrEqual(1)
      expect(token.y + token.height).toBeLessThanOrEqual(1)
      expect(token.source.pageRef).toEqual({ num: 3, gen: 0 })
    }
  })
  it("refuses to claim complete extraction for blank and mixed text/blank pages", async () => {
    const empty = await extractInvoiceEvidence(makeSyntheticPdf([]))
    expect(empty.issues.join(" ")).toContain("OCR is unsupported")
    const mixed = await extractInvoiceEvidence(
      makeSyntheticPdf(["Amount Due £10.00"], { extraBlankPage: true }),
    )
    expect(mixed.pages.length).toBe(2)
    expect(mixed.issues.join(" ")).toContain("Page 2")
  })
  it("names unsupported rotated text rather than claiming reliable geometry", async () => {
    const parsed = await parseInvoicePdf(makeSyntheticPdf(["Amount Due £10.00"], { rotation: 90 }))
    expect(parsed.issues.join(" ")).toContain("orientation")
  })
  it("fails without truncating when document, page or token budgets are exceeded", async () => {
    const bytes = makeSyntheticPdf(["Amount Due GBP 125.00"])
    await expect(parseInvoicePdf(bytes, { maxBytes: 5 })).rejects.toThrow("byte limit")
    await expect(
      parseInvoicePdf(makeSyntheticPdf(["Amount Due £10.00"], { extraBlankPage: true }), {
        maxPages: 1,
      }),
    ).rejects.toThrow("page limit")
    await expect(parseInvoicePdf(bytes, { maxPages: 0 })).rejects.toThrow("positive safe integers")
    await expect(parseInvoicePdf(bytes, { maxTokens: 1 })).rejects.toThrow("token limit")
    await expect(parseInvoicePdf(new TextEncoder().encode("not a pdf"))).rejects.toThrow(
      "Not a PDF",
    )
  })
  it("honors cancellation", async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(parseInvoicePdf(makeSyntheticPdf([]), { signal: abort.signal })).rejects.toThrow()
  })
})
