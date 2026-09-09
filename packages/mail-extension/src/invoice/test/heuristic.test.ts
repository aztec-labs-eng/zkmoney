import { describe, expect, it } from "vitest"

import { extractHeuristic, normalizeLooseAmount, normalizeLooseDate } from "../heuristic"

const EU_BODY = [
  "Sehr geehrte Kundin,",
  "",
  "Rechnung Nr. 2026-114 für März.",
  "Zwischensumme: 1.000,00 EUR",
  "Gesamtbetrag: 1.190,00 EUR",
  "Zahlbar bis 30.09.2026.",
].join("\n")

describe("extractHeuristic", () => {
  it("reads a European invoice mail", () => {
    const result = extractHeuristic({
      subject: "Ihre Rechnung",
      from: "Bäckerei Sonnenschein <billing@sonnenschein.test>",
      body: EU_BODY,
    })
    expect(result).toMatchObject({
      issuer: "Bäckerei Sonnenschein",
      reference: "2026-114",
      totalAmount: "1190.00",
      currency: "EUR",
      dueDate: "2026-09-30",
    })
    expect(result?.warnings).toContain("fields inferred from free text")
  })

  it("reads a US invoice mail and prefers the subject amount", () => {
    const result = extractHeuristic({
      subject: "Invoice #A-991 for $1,234.56",
      from: "accounts@widgets.test",
      body: "Your balance due is $1,234.56. Due by March 3, 2026. Credit limit $50,000.00",
    })
    expect(result).toMatchObject({
      issuer: "widgets.test",
      reference: "A-991",
      totalAmount: "1234.56",
      currency: "USD",
      dueDate: "2026-03-03",
    })
  })

  it("prefers a line that calls itself a total over a larger number elsewhere", () => {
    const result = extractHeuristic({
      subject: "Your receipt",
      from: null,
      body: "Coverage up to €10.000,00\nTotal: €42,50\n",
    })
    expect(result?.totalAmount).toBe("42.50")
  })

  it("flags an ambiguous slash date", () => {
    const result = extractHeuristic({
      subject: "Invoice 5512",
      from: null,
      body: "Amount 100.00 EUR, due by 03/04/2026",
    })
    expect(result?.dueDate).toBe("2026-03-04")
    expect(result?.warnings).toContain("ambiguous date order in 03/04/2026")
  })

  it("reads an unambiguous day-first date without a warning", () => {
    const result = extractHeuristic({
      subject: "Invoice 5512",
      from: null,
      body: "Amount 100.00 EUR, due by 22/04/2026",
    })
    expect(result?.dueDate).toBe("2026-04-22")
    expect(result?.warnings).toEqual(["fields inferred from free text"])
  })

  it("ignores mail that is not about an invoice", () => {
    expect(
      extractHeuristic({ subject: "Lunch?", from: "a@b.test", body: "€10 at the usual place" }),
    ).toBeNull()
  })

  it("ignores an invoice mention with nothing to act on", () => {
    expect(
      extractHeuristic({ subject: "About your invoice", from: "a@b.test", body: "Call us." }),
    ).toBeNull()
  })

  it("does not mistake the word after 'invoice' for a number", () => {
    const result = extractHeuristic({
      subject: "Invoice attached",
      from: null,
      body: "Total: $12.00",
    })
    expect(result?.reference).toBeNull()
    expect(result?.totalAmount).toBe("12.00")
  })
})

describe("normalizeLooseAmount", () => {
  it("resolves the separator conventions", () => {
    expect(normalizeLooseAmount("1.234,56")).toBe("1234.56")
    expect(normalizeLooseAmount("1,234.56")).toBe("1234.56")
    expect(normalizeLooseAmount("1'234.56")).toBe("1234.56")
    expect(normalizeLooseAmount("49,90")).toBe("49.90")
    expect(normalizeLooseAmount("1,234")).toBe("1234")
    expect(normalizeLooseAmount("12")).toBe("12")
    expect(normalizeLooseAmount("n/a")).toBeNull()
  })
})

describe("normalizeLooseDate", () => {
  it("maps the written forms onto ISO dates", () => {
    const warnings: string[] = []
    expect(normalizeLooseDate("2026-09-30", warnings)).toBe("2026-09-30")
    expect(normalizeLooseDate("30.09.2026", warnings)).toBe("2026-09-30")
    expect(normalizeLooseDate("1 October 2026", warnings)).toBe("2026-10-01")
    expect(normalizeLooseDate("Oct 1, 2026", warnings)).toBe("2026-10-01")
    expect(normalizeLooseDate("30.09.26", warnings)).toBe("2026-09-30")
    expect(normalizeLooseDate("Fooember 1, 2026", warnings)).toBeNull()
    expect(warnings).toEqual([])
  })
})
