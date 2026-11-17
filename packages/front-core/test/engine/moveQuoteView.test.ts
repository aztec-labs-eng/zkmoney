// @vitest-environment node
// What the move sheet shows of a quote: what leaves the source, what lands, the fee, in dollars.
import { describe, expect, it } from "vitest"
import type { MoveQuote } from "../../src/engine/moveTransition"
import { sharesFor, sheetQuote, vaultSwapSheetQuote } from "../../src/engine/moveQuoteView"

const ONE = 10n ** 18n
const railQuote = (q: { value: bigint; net: bigint }): MoveQuote => ({
  routed: q.net,
  relayerTip: 0n,
  conversionOut: q.net,
  conversionMinOut: q.net,
  expectedOut: q.value,
  minOut: q.value,
  withdrawalFee: 0n,
})

describe("sheetQuote", () => {
  it("shows a vault's 6-decimal asset in dollars beside the DAI it moves", () => {
    // In: 800 DAI burned, 799.37 USDC converted for the vault.
    expect(
      sheetQuote("in", 800n * ONE, railQuote({ value: 760n * ONE, net: 799_370_000n }), 6),
    ).toMatchObject({ value: 800n * ONE, net: (79_937n * ONE) / 100n, fee: (63n * ONE) / 100n })
    // Out: 760 shares redeem 798 USDC, converted to 797.50 DAI.
    expect(
      sheetQuote(
        "out",
        760n * ONE,
        railQuote({ value: 798_000_000n, net: (7975n * ONE) / 10n }),
        6,
      ),
    ).toMatchObject({ value: 798n * ONE, net: (7975n * ONE) / 10n, fee: ONE / 2n })
  })
})

describe("vaultSwapSheetQuote", () => {
  it("takes the shares' worth as what leaves and the destination's 6-decimal intake as what lands", () => {
    // $798 of shares swap into a vault that takes in 797.50 USDC.
    const quote = railQuote({ value: 760n * ONE, net: 797_500_000n })
    expect(vaultSwapSheetQuote(760n * ONE, 798n * ONE, quote, 6)).toMatchObject({
      value: 798n * ONE,
      net: (7975n * ONE) / 10n,
      fee: ONE / 2n,
    })
  })
})

describe("sharesFor", () => {
  it("prices dollars in shares at the position's rate, capping at every share", () => {
    const position = { shares: 100n, value: 105n }
    expect(sharesFor(position, 21n)).toBe(20n)
    expect(sharesFor(position, 105n)).toBe(100n)
    expect(sharesFor(position, 200n)).toBe(100n)
    expect(sharesFor({ shares: 0n, value: 0n }, 5n)).toBe(0n)
  })
})
