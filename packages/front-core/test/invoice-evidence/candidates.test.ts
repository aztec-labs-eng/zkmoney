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

function multilineEvidence(texts: string[], pages = texts.map(() => 1)) {
  const tokens = texts.map((text, id) => ({
    ...evidence(text).tokens[0],
    id,
    page: pages[id],
    y: 0.1 + id * 0.04,
    source: { ...evidence(text).tokens[0].source, itemIndex: id },
  }))
  const lines = buildLines(tokens)
  return { tokens, lines, candidates: enumerateCandidates(tokens, lines) }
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
  it("retains registry currencies, attached codes and unknown explicit currency codes", () => {
    const { candidates } = evidence(
      "RUB100.00; 200.00RUB; ZWG 300; XCG 400; Currency: QQQ; 500 ABC",
    )
    expect(candidates.filter((c) => c.type === "currency").map((c) => c.normalizedValue)).toEqual([
      "RUB",
      "RUB",
      "ZWG",
      "XCG",
      "QQQ",
      "ABC",
    ])
    expect(candidates.filter((c) => c.type === "money").map((c) => c.normalizedValue)).toEqual([
      "100.00",
      "200.00",
      "300.00",
      "400.00",
      "500.00",
    ])
    expect(
      evidence("INVOICE VAT TOTAL INV-2026").candidates.some((c) => c.type === "currency"),
    ).toBe(false)
    const unknownAttached = evidence("ABC123.45; 543.21QQQ").candidates
    expect(
      unknownAttached.filter((c) => c.type === "currency").map((c) => c.normalizedValue),
    ).toEqual(["ABC", "QQQ"])
    expect(unknownAttached.filter((c) => c.type === "money").map((c) => c.normalizedValue)).toEqual(
      ["123.45", "543.21"],
    )
  })
  it("retains wrapped IBAN segments with exact provenance and deterministic outer context", () => {
    const { tokens, lines, candidates } = multilineEvidence([
      "Bank transfer",
      "IBAN: GB82 WEST 1234",
      "5698 7654 32 (GBP)",
      "Thank you",
    ])
    const iban = candidates.find(
      (c) => c.type === "iban" && c.normalizedValue === "GB82WEST12345698765432",
    )!
    expect(iban).toMatchObject({
      rawValue: "GB82 WEST 1234\n5698 7654 32",
      tokenIds: [1, 2],
      page: 1,
      span: { lineId: 1, start: 6, end: 20 },
      spans: [
        { lineId: 1, start: 6, end: 20 },
        { lineId: 2, start: 0, end: 12 },
      ],
    })
    expect(iban.bbox.y).toBeCloseTo(tokens[1].y)
    expect(iban.bbox.y + iban.bbox.height).toBeCloseTo(tokens[2].y + tokens[2].height)
    for (const segment of iban.spans!) {
      const line = lines.find((line) => line.id === segment.lineId)!
      expect(iban.rawValue).toContain(line.text.slice(segment.start, segment.end))
    }
    const contexts = buildCandidateContexts(tokens, lines, candidates)
    expect(contexts.find((c) => c.candidateId === iban.id)).toMatchObject({
      sameLine: "IBAN: GB82 WEST 1234\n5698 7654 32 (GBP)",
      left: "IBAN:",
      right: "(GBP)",
      above: "Bank transfer",
      below: "Thank you",
    })
    expect(buildCandidateContexts(tokens, lines, enumerateCandidates(tokens, lines))).toEqual(
      contexts,
    )
  })
  it("keeps repeated wrapped bank occurrences and spaced prefixes without crossing pages", () => {
    const { candidates } = multilineEvidence([
      "IBAN GB 82 WEST",
      "1234 5698",
      "7654 32",
      "IBAN GB 82 WEST",
      "1234 5698",
      "7654 32",
    ])
    const found = candidates.filter(
      (c) => c.type === "iban" && c.normalizedValue === "GB82WEST12345698765432",
    )
    expect(found).toHaveLength(2)
    expect(found.map((c) => c.spans?.length)).toEqual([3, 3])
    expect(
      multilineEvidence(["GB82 WEST 1234", "5698 7654 32"], [1, 2]).candidates.some(
        (c) => c.type === "iban",
      ),
    ).toBe(false)
  })
  it("bounds unknown-country bank syntax without silently truncating or skipping lines", () => {
    const { candidates } = multilineEvidence([
      "ZZ12 ABCD 1234",
      "5678 9012 3456 7890 1234 5678",
      "9012",
    ])
    const ibans = candidates.filter((c) => c.type === "iban")
    expect(ibans.some((c) => c.normalizedValue === "ZZ12ABCD12345678")).toBe(true)
    expect(ibans.every((c) => c.normalizedValue.length <= 34)).toBe(true)
    expect(
      multilineEvidence(["GB82 WEST 1234", "Note:", "5698 7654 32"]).candidates.some(
        (c) => c.type === "iban",
      ),
    ).toBe(false)
  })
  it("retains decimal-comma amounts, grouping and signed credits with exact provenance", () => {
    const { lines, candidates } = evidence(
      "Due EUR 1.234,56; credit (€12,34); tax -EUR 5,67; fee EUR ,45.",
    )
    const amounts = candidates.filter((c) => c.type === "money")
    expect(amounts.map((c) => c.normalizedValue)).toEqual(
      expect.arrayContaining(["1234.56", "-12.34", "-5.67", "0.45"]),
    )
    for (const candidate of amounts)
      expect(lines[0].text.slice(candidate.span.start, candidate.span.end)).toBe(candidate.rawValue)
    expect(evidence("EUR 999999999999999999,99").candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "money", normalizedValue: "999999999999999999.99" }),
      ]),
    )
  })
  it("preserves both plausible interpretations of ambiguous separators", () => {
    const amounts = evidence(
      "GBP 1,234; EUR 1.234; credit (EUR 2,345); GBP 1,234.56; EUR 1.234,56",
    ).candidates.filter((c) => c.type === "money")
    const valuesFor = (raw: string) =>
      amounts.filter((c) => c.rawValue === raw).map((c) => c.normalizedValue)
    expect(valuesFor("GBP 1,234")).toEqual(["1234.00", "1.234"])
    expect(valuesFor("EUR 1.234")).toEqual(["1.234", "1234.00"])
    expect(valuesFor("(EUR 2,345)")).toEqual(["-2345.00", "-2.345"])
    expect(valuesFor("GBP 1,234.56")).toEqual(["1234.56"])
    expect(valuesFor("EUR 1.234,56")).toEqual(["1234.56"])
  })
  it.each(["100 200,300.40", "100 200.300,40"])("retains complete numeric cells in %s", (text) => {
    const amounts = evidence(text).candidates.filter((c) => c.type === "money")
    expect(amounts.map((c) => c.normalizedValue)).toEqual(
      expect.arrayContaining(["100200300.40", "100.00", "200300.40"]),
    )
    const cell = amounts.find((c) => c.normalizedValue === "200300.40")!
    expect(cell.rawValue).toBe(text.slice(4))
    expect(cell.span).toMatchObject({ start: 4, end: text.length })
  })
  it("refuses truncation and generates one escaped context for each occurrence", () => {
    const { tokens, lines, candidates } = evidence("Amount Due £10.00, Amount Due £10.00")
    expect(candidates.filter((c) => c.type === "money")).toHaveLength(2)
    expect(() => enumerateCandidates(tokens, lines, 1)).toThrow("refusing to truncate")
    expect(buildCandidateContexts(tokens, lines, candidates)).toHaveLength(candidates.length)
  })
})
