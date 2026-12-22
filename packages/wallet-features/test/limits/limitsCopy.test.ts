// @vitest-environment node
import { describe, expect, it } from "vitest"
import { swapCapacityNote, swapCreditNote } from "../../src/limits/limitsCopy"

describe.each([
  ["swapCreditNote", swapCreditNote],
  ["swapCapacityNote", swapCapacityNote],
])("%s", (_, note) => {
  it("fills both tokens, and reads differently with their places swapped", () => {
    const text = note("TOKA", "TOKB")
    expect(text).toContain("TOKA")
    expect(text).toContain("TOKB")
    expect(text).not.toContain("{")
    expect(note("TOKB", "TOKA")).not.toBe(text)
  })
})
