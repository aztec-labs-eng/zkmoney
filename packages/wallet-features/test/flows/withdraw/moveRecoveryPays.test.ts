import { describe, expect, it } from "vitest"
import { moveRecoveryPays } from "../../../src/flows/withdraw/moveRecoveryPays"
import exitCopy from "../../../src/withdraw/SwapExitModal/SwapExitModal.copy"

describe("moveRecoveryPays", () => {
  const out = { rail: "executor", direction: "out", amount: 1_500n * 10n ** 18n } as const
  const svDAI = { shareSymbol: "svDAI", shareDecimals: 18 }

  it.each([
    ["a vault move out, in its shares", out, svDAI, { symbol: "svDAI", amount: "1,500 svDAI" }],
    [
      "a vault move out, in its vault's share decimals",
      { ...out, amount: 2_500_000n },
      { shareSymbol: "svUSDC", shareDecimals: 6 },
      { symbol: "svUSDC", amount: "2.5 svUSDC" },
    ],
    ["a vault move out before its price is read", out, undefined, { symbol: exitCopy.shares }],
    [
      "a vault move in, in the DAI it moved",
      { ...out, direction: "in" },
      svDAI,
      { symbol: "DAI", amount: "$1,500.00" },
    ],
    [
      "a Sky move out, in the DAI its quote expects",
      { ...out, rail: "skyEscrow", quote: { expectedOut: 1_510n * 10n ** 18n } },
      svDAI,
      { symbol: "DAI", amount: "$1,510.00" },
    ],
    [
      "a Sky move out with no quote",
      { ...out, rail: "skyEscrow" },
      svDAI,
      { symbol: "DAI", amount: undefined },
    ],
  ] as const)("names what %s recovers", (_, move, price, pays) => {
    expect(moveRecoveryPays(move as never, price)).toEqual(pays)
  })
})
