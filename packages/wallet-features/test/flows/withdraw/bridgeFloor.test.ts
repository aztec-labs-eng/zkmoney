import { afterEach, describe, expect, it, vi } from "vitest"
import { acrossBridgeRoute, quoteExecutorBridgeOut, stableConversionMinOut } from "@obsidion/sdk"

import { belowFloorCost } from "../../../src/flows/withdraw/bridgeOutQuote"

/**
 * Drift test: `belowFloorCost` parses oxide-client's refusal text, so each case raises the refusal
 * through the vendored code, never a copy of its message.
 */
describe("belowFloorCost", () => {
  const route = acrossBridgeRoute("USDT", 8453)!
  const E18 = 10n ** 18n
  const fees = (over: { minDeposit?: string; gasFee?: string } = {}) =>
    new Response(
      JSON.stringify({
        totalRelayFee: { pct: "0" },
        relayerGasFee: { pct: "0", total: over.gasFee ?? "0" },
        limits: { minDeposit: over.minDeposit ?? "0", maxDeposit: (10n ** 15n).toString() },
        outputToken: { decimals: route.acrossOutputTokenDecimals },
      }),
    )
  // Each refusal comes before the route's simulation, so no L1 client is read.
  const refusal = (amount: bigint, response: Response) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    )
    return quoteExecutorBridgeOut({} as never, {} as never, {} as never, {
      token: "USDT",
      chainId: 8453,
      amount,
      proverTip: 0n,
      fee: 0n,
      acrossApiUrl: "https://across.test",
    }).then(
      () => undefined,
      (e: unknown) => e,
    )
  }
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("reads the release tip oxide-client names, in DAI", () => {
    // The check the executor's quote makes once its simulation priced the tip: here the tip takes
    // all the route has.
    const refused = (() => {
      try {
        stableConversionMinOut({ amount: 10n, proverTip: 0n, fee: 0n, relayerTip: 10n })
      } catch (e) {
        return e
      }
    })()
    expect(belowFloorCost(refused)).toBe(10n)
  })

  it("scales Across's minimum and fee from its 6-decimal input to DAI", async () => {
    expect(belowFloorCost(await refusal(E18, fees({ minDeposit: "5000000" })))).toBe(
      5_000_000n * 10n ** 12n,
    )
    expect(belowFloorCost(await refusal(E18, fees({ gasFee: "1000000" })))).toBe(
      2_000_000n * 10n ** 12n,
    )
    const tooLow = new Response(
      JSON.stringify({ message: "Bridge amount 1000 is too low to cover bridge fees 39556" }),
      { status: 400 },
    )
    expect(belowFloorCost(await refusal(E18, tooLow))).toBe(39_556n * 10n ** 12n)
  })

  it("keeps Across's code when it refuses too small an amount without naming its least", async () => {
    const tooLow = new Response(
      JSON.stringify({
        code: "AMOUNT_TOO_LOW",
        message: "Sent amount is too low relative to fees",
      }),
      { status: 400 },
    )
    const refused = await refusal(E18, tooLow)
    expect(refused).toMatchObject({ code: "bridge.belowFee" })
    expect(belowFloorCost(refused)).toBeUndefined()
  })

  it("leaves any other failure alone", () => {
    expect(belowFloorCost(new Error("Across has no route there"))).toBeUndefined()
  })
})
