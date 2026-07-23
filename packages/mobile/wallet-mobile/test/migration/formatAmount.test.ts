import { describe, expect, it } from "vitest"
import { formatMigrationAmount } from "@/migration/formatAmount"

describe("formatMigrationAmount (R13 — format once, at the UI boundary)", () => {
  it("renders a raw base-units record amount at token scale", () => {
    expect(formatMigrationAmount("120000000", 6)).toBe("120")
    expect(formatMigrationAmount("1500000", 6)).toBe("1.5")
  })

  it("renders zero and empty inputs as-is", () => {
    expect(formatMigrationAmount("0", 6)).toBe("0")
    expect(formatMigrationAmount("", 6)).toBe("")
    expect(formatMigrationAmount(undefined, 6)).toBe("")
  })

  it("fails soft on a malformed persisted value", () => {
    expect(formatMigrationAmount("not-a-number", 6)).toBe("not-a-number")
  })
})
