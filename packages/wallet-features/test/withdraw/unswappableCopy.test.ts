import { describe, expect, it } from "vitest"
import { moveRecoverySymbol } from "../../src/withdraw/unswappableCopy"
import exitCopy from "../../src/withdraw/SwapExitModal/SwapExitModal.copy"

describe("moveRecoverySymbol", () => {
  const out = { rail: "executor", direction: "out" } as const

  it.each([
    ["a vault move out", out, "svDAI", "svDAI"],
    ["a vault move out before its share symbol is read", out, undefined, exitCopy.shares],
    ["a vault move in", { rail: "executor", direction: "in" }, "svDAI", "DAI"],
    [
      "a Sky move out, whose escrow holds DAI",
      { rail: "skyEscrow", direction: "out" },
      "sUSDS",
      "DAI",
    ],
  ] as const)("names the token %s recovers", (_, move, shareSymbol, symbol) => {
    expect(moveRecoverySymbol(move, shareSymbol)).toBe(symbol)
  })
})
