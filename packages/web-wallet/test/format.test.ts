import { describe, expect, it, vi } from "vitest"
import { amountError, decimalInput, parseAmount } from "../src/ui/format"

vi.mock("@obsidion/front-core", async () => ({
  ...(await import("../../front-core/src/utils/validate")),
  ...(await import("../../front-core/src/utils/amountInput")),
}))

describe("decimalInput", () => {
  it("folds a comma decimal separator to a dot so the amount parses", () => {
    expect(decimalInput("0,2")).toBe("0.2")
    expect(amountError(decimalInput("0,2"))).toBeUndefined()
    expect(parseAmount(decimalInput("12,34"))).toBe(12.34)
    expect(decimalInput("5")).toBe("5")
    expect(amountError(decimalInput("1,2,3"))).toBe("Enter a number")
  })
})
