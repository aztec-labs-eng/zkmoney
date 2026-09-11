import { describe, expect, it } from "vitest"
import type { PdfToken } from "@obsidion/core/types"
import {
  buildLines,
  enumerateCandidates,
  buildCandidateContexts,
  normalizeDate,
} from "../../src/invoice-evidence/index"

function evidence(text: string) {
  const token: PdfToken = {
    id: 0,
    page: 1,
    text,
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.02,
    source: {
      documentSha256: "test",
      pageRef: null,
      itemIndex: 0,
      charStart: 0,
      charEnd: text.length,
      fontName: "test",
      transform: [1, 0, 0, 1, 0, 0],
    },
  }
  const lines = buildLines([token])
  return { tokens: [token], lines, candidates: enumerateCandidates([token], lines) }
}

describe("deterministic candidate grammar", () => {
  it("retains punctuation-delimited amounts, signed credits and arbitrary exact decimal precision", () => {
    const values = evidence(
      "Amount Due £10.00. Credit (£1.25); discount -£0.50; figure GBP 999999999999999999.99.",
    )
      .candidates.filter((c) => c.type === "money")
      .map((c) => c.normalizedValue)
    expect(values).toEqual(["10.00", "-1.25", "-0.50", "999999999999999999.99"])
  })
  it("retains component figures when spaces might be grouping or adjacent numeric columns", () => {
    expect(
      evidence("100 200")
        .candidates.filter((c) => c.type === "money")
        .map((c) => c.normalizedValue),
    ).toEqual(expect.arrayContaining(["100.00", "200.00", "100200.00"]))
  })
  it("does not discard checksum-invalid bank syntax or unknown country prefixes", () => {
    expect(evidence("IBAN GB00 WEST 1234 5698 7654 32").candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "iban", normalizedValue: "GB00WEST12345698765432" }),
      ]),
    )
    expect(evidence("IBAN ZZ12 ABCD 1234 5678").candidates.some((c) => c.type === "iban")).toBe(
      true,
    )
  })
  it("does not guess invalid dates or ambiguous numeric dates", () => {
    expect(normalizeDate("31 February 2026")).toBe("31 February 2026")
    expect(normalizeDate("03/04/2026")).toBe("03/04/2026")
    expect(normalizeDate("29 February 2024")).toBe("2024-02-29")
    expect(normalizeDate("September 11, 2026")).toBe("2026-09-11")
  })
  it("includes supplier names with digits and ampersands and common September abbreviations", () => {
    expect(evidence("Supplier: Example 3D & Sons Ltd").candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "name", normalizedValue: "Example 3D & Sons Ltd" }),
      ]),
    )
    expect(evidence("Due Date: 11 Sept 2026").candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "date", normalizedValue: "2026-09-11" }),
      ]),
    )
  })
  it("refuses truncation and generates one escaped context for each occurrence", () => {
    const { tokens, lines, candidates } = evidence("Amount Due £10.00, Amount Due £10.00")
    expect(candidates.filter((c) => c.type === "money")).toHaveLength(2)
    expect(() => enumerateCandidates(tokens, lines, 1)).toThrow("refusing to truncate")
    expect(buildCandidateContexts(tokens, lines, candidates)).toHaveLength(candidates.length)
  })
})
