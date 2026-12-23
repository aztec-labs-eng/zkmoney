// @vitest-environment node
/** A route's fee: the direct route off the executor alone, the floor it sets, and when it settles. */
import { describe, expect, it } from "vitest"
import { formatUnits, type Address } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  directQuote,
  simulateSwapForTuple,
  type WithdrawalQuoteState,
} from "../../../src/engine/withdrawals/routeQuote"
import { settledFloor, withdrawalFeeDisplay } from "../../../src/engine/withdrawals/swapQuotes"

const TIP = 3n * 10n ** 18n
/** The source executor's withdrawal fee. */
const FEE = 10n ** 17n
/** What every route takes before its own tips: the executor's fee and the release's relayer tip. */
const RELEASE = FEE + WITHDRAW_RELAYER_TIP
const fee = (swapRelayerTip = TIP) => ({
  withdrawalFee: FEE,
  withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
  swapRelayerTip,
  proverTip: 0n,
  floorAtomic: RELEASE + swapRelayerTip,
})
describe("directQuote", () => {
  const executor = { status: "ready", value: { fee: FEE }, refreshing: false } as const

  it("prices the direct route off the executor's fee, its tips and the typed amount", () => {
    expect(directQuote(executor, 2n, 5n)).toEqual({
      status: "ready",
      fee: {
        withdrawalFee: FEE,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        swapRelayerTip: 0n,
        proverTip: 2n,
        floorAtomic: RELEASE + 2n,
      },
      estimate: { amountOut: 5n, decimals: 18 },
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
  const priced: WithdrawalQuoteState = { status: "ready", fee: fee() }

  it("states the whole floor, and nothing until the route is priced", () => {
    expect(withdrawalFeeDisplay({ status: "loading" })).toBeUndefined()
    expect(withdrawalFeeDisplay({ status: "unavailable" })).toBeUndefined()
    expect(withdrawalFeeDisplay(priced)).toBe(formatUnits(RELEASE + TIP, 18))
  })
})

describe("settledFloor", () => {
  const cent = 10n ** 16n

  it("keeps the floor the burn carries while the quote stays within a cent of it", () => {
    const floor = 335n * cent
    expect(settledFloor(floor, floor + 1n)).toBe(floor)
    expect(settledFloor(floor, floor - 1n)).toBe(floor)
    expect(settledFloor(floor, floor + cent - 1n)).toBe(floor)
  })

  it("follows a fee that moved by a cent or more", () => {
    const floor = 335n * cent
    expect(settledFloor(floor, floor + cent)).toBe(floor + cent)
    expect(settledFloor(floor, floor - cent)).toBe(floor - cent)
  })

  it("keeps the floor while the route is unpriced", () => {
    expect(settledFloor(335n * cent, undefined)).toBe(335n * cent)
    expect(settledFloor(0n, undefined)).toBe(0n)
  })
})

describe("simulateSwapForTuple", () => {
  const PORTAL = `0x${"70".repeat(20)}` as Address
  const tuple = {
    portal: PORTAL,
    token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
    plainWithdrawalExecutor: `0x${"e8".repeat(20)}`,
    stablecoinWithdrawalExecutor: `0x${"e7".repeat(20)}`,
  }

  it("refuses an ETH payout where the executor has no swap adapters", async () => {
    const page = {
      chain: {
        // A bridge-out's adapters, but no Uniswap V3 or WETH one.
        multiStepExecutor: async () => ({
          id: "fea-multistep",
          address: `0x${"e0".repeat(20)}`,
          adapters: { makerPsm: `0x${"a1".repeat(20)}`, across: `0x${"a3".repeat(20)}` },
        }),
      },
    }
    await expect(
      simulateSwapForTuple(
        { output: "ETH", amountAtomic: 100n * 10n ** 18n },
        tuple as never,
        page as never,
      ),
    ).rejects.toMatchObject({ code: "config.invalid" })
  })

  it("prices a payout on the stablecoin executor where the multi-step one lacks the route's adapters", async () => {
    const page = {
      chain: {
        multiStepExecutor: async () => ({
          id: "fea-multistep",
          address: `0x${"e0".repeat(20)}`,
          adapters: { makerPsm: `0x${"a1".repeat(20)}` },
        }),
        withdrawalExecutorAt: (address: Address) => ({
          read: async () => ({ address, kind: "plain", portal: PORTAL, fee: FEE }),
        }),
      },
    }
    // USDT converts through Curve, which this executor has no adapter for.
    expect(await simulateSwapForTuple({ output: "USDT" }, tuple as never, page as never)).toEqual({
      fee: fee(0n),
    })
  })
})
