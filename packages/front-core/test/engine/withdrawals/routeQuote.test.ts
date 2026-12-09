// @vitest-environment node
/** A route's fee: the direct route off the executor alone, the floor it sets, and when it settles. */
import { describe, expect, it, vi } from "vitest"
import { formatUnits, type Address } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
const quoteStablecoinPayout = vi.hoisted(() => vi.fn())
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  quoteStablecoinPayout,
}))

import {
  directQuote,
  routeFee,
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

  it("prices a relayed burn at the executor's fee alone: no relayer tip and no prover tip", () => {
    expect(directQuote(executor, 2n, 5n, true)).toEqual({
      status: "ready",
      fee: {
        withdrawalFee: FEE,
        withdrawalRelayerTip: 0n,
        swapRelayerTip: 0n,
        proverTip: 0n,
        floorAtomic: FEE,
      },
      estimate: { amountOut: 5n, decimals: 18 },
    })
    expect(routeFee(2n, { fee: FEE }, undefined, false).floorAtomic).toBe(RELEASE + 2n)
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

  it("prices an ETH swap on its escrow, with the escrow's relayer tip", async () => {
    const simulate = vi.fn(async () => ({
      relayerTip: TIP,
      amountOut: 3n * 10n ** 16n,
      decimals: 18,
    }))
    const page = {
      chain: {
        swapSimulator: () => ({ ready: async () => ({ simulate }) }),
        withdrawalExecutorAt: (address: Address) => ({
          read: async () => ({ address, fee: FEE, portal: PORTAL }),
        }),
      },
    }
    const quote = await simulateSwapForTuple(
      { output: "ETH", amountAtomic: 100n * 10n ** 18n },
      tuple as never,
      page as never,
    )
    expect(simulate).toHaveBeenCalledOnce()
    expect(quote.fee).toEqual(fee())
    expect(quote.estimate).toEqual({ amountOut: 3n * 10n ** 16n, decimals: 18 })
  })

  const stablecoinPage = {
    config: { l1Chain: { id: 1 }, l1RpcUrl: "http://l1.test" },
    chain: {
      withdrawalExecutorAt: (address: Address) => ({
        read: async () => ({ address, fee: FEE, portal: PORTAL }),
      }),
    },
  }
  const usdc = (relayed: boolean) =>
    simulateSwapForTuple(
      { output: "USDC", amountAtomic: 100n * 10n ** 18n, proverTip: 7n, relayed },
      tuple as never,
      stablecoinPage as never,
    )

  it("quotes a swapped payout with the release's relayer tip and the burn's prover tip", async () => {
    quoteStablecoinPayout.mockReset().mockResolvedValue({ amountOut: 99_000_000n, gasOut: 0n })

    const quote = await usdc(false)

    expect(quote.fee).toMatchObject({
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 7n,
      floorAtomic: RELEASE + 7n,
    })
    expect(quoteStablecoinPayout.mock.calls[0]![1]).toMatchObject({
      relayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 7n,
    })
  })

  it("quotes a relayed swapped payout with neither tip, as its burn carries neither", async () => {
    quoteStablecoinPayout.mockReset().mockResolvedValue({ amountOut: 99_900_000n, gasOut: 0n })

    const quote = await usdc(true)

    expect(quote.fee).toMatchObject({
      withdrawalRelayerTip: 0n,
      proverTip: 0n,
      floorAtomic: FEE,
    })
    expect(quoteStablecoinPayout.mock.calls[0]![1]).toMatchObject({
      relayerTip: 0n,
      proverTip: 0n,
    })
    expect(quote.estimate).toEqual({ amountOut: 99_900_000n, decimals: 6 })
  })

  it("keeps an ETH swap's tips whatever the deployment relays: its escrow is not relayed", async () => {
    const simulate = vi.fn(async () => ({ relayerTip: TIP, amountOut: 1n, decimals: 18 }))
    const page = {
      chain: {
        swapSimulator: () => ({ ready: async () => ({ simulate }) }),
        withdrawalExecutorAt: (address: Address) => ({
          read: async () => ({ address, fee: FEE, portal: PORTAL }),
        }),
      },
    }

    const quote = await simulateSwapForTuple(
      { output: "ETH", amountAtomic: 100n * 10n ** 18n, relayed: true },
      tuple as never,
      page as never,
    )

    expect(quote.fee).toEqual(fee())
  })
})
