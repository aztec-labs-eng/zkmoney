// @vitest-environment node
/** A route's fee: the direct route off the executor alone, and the floor it sets. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import {
  directQuote,
  simulateSwapForTuple,
  type WithdrawalQuoteState,
} from "../../../src/engine/withdrawals/routeQuote"
import { withdrawalFeeDisplay } from "../../../src/engine/withdrawals/swapQuotes"

/** The source executor's withdrawal fee. */
const FEE = 2n * 10n ** 17n
/** A faster withdrawal's price. */
const FASTER = 4n * 10n ** 17n

describe("directQuote", () => {
  const executor = { status: "ready", value: { fee: FEE }, refreshing: false } as const

  it("prices the direct route off the executor's fee, the speed's price and the typed amount", () => {
    expect(directQuote(executor, FASTER, 5n)).toEqual({
      status: "ready",
      fee: { withdrawalFee: FEE, proverTip: FASTER, floorAtomic: FEE + FASTER },
      estimate: { amountOut: 5n, decimals: 18 },
    })
  })

  it("names who the executor pays its fee to", () => {
    const beneficiary = `0x${"be".repeat(20)}` as const
    const terms = { status: "ready", value: { fee: FEE, beneficiary }, refreshing: false } as const
    expect(directQuote(terms, 0n, undefined)).toEqual({
      status: "ready",
      fee: { withdrawalFee: FEE, feeBeneficiary: beneficiary, proverTip: 0n, floorAtomic: FEE },
      estimate: undefined,
    })
  })

  it("loads while the executor is read, and closes without one or once its read failed", () => {
    expect(directQuote({ status: "pending", refreshing: false }, 0n, 5n)).toEqual({
      status: "loading",
    })
    expect(
      directQuote({ status: "failed", error: new Error("rpc"), refreshing: false }, 0n, 5n),
    ).toEqual({
      status: "unavailable",
    })
    expect(directQuote(null, 0n, 5n)).toEqual({ status: "unavailable" })
  })
})

describe("swap fee helpers", () => {
  const priced: WithdrawalQuoteState = {
    status: "ready",
    fee: { withdrawalFee: FEE, proverTip: FASTER, floorAtomic: FEE + FASTER },
  }

  it("states the whole floor, and nothing until the route is priced", () => {
    expect(withdrawalFeeDisplay({ status: "loading" })).toBeUndefined()
    expect(withdrawalFeeDisplay({ status: "unavailable" })).toBeUndefined()
    expect(withdrawalFeeDisplay(priced)).toBe(formatUnits(FEE + FASTER, 18))
  })
})

describe("simulateSwapForTuple", () => {
  const tuple = {
    portal: `0x${"70".repeat(20)}`,
    token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  }

  // A bridge-out's adapters, but no Uniswap V3, WETH or Curve one.
  it.each(["ETH", "USDT"] as const)(
    "refuses a payout in %s where the executor lacks its adapters",
    async (output) => {
      const page = {
        chain: {
          multiStepExecutor: async () => ({
            id: "fea-multistep",
            address: `0x${"e0".repeat(20)}`,
            adapters: { makerPsm: `0x${"a1".repeat(20)}`, across: `0x${"a3".repeat(20)}` },
          }),
        },
      }
      await expect(
        simulateSwapForTuple(
          { output, amountAtomic: 100n * 10n ** 18n },
          tuple as never,
          page as never,
        ),
      ).rejects.toMatchObject({ code: "config.invalid" })
    },
  )
})
