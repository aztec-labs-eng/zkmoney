import { describe, expect, it } from "vitest"
import { savingsMoveLabel } from "../../../src/core/services/savings/savingsMoveCopy"

describe("savingsMoveLabel", () => {
  it("names the move by its destination, never Ethereum", () => {
    expect(savingsMoveLabel("in")).toBe("Moving to Savings")
    expect(savingsMoveLabel("out")).toBe("Moving to Main Account")
  })
})
