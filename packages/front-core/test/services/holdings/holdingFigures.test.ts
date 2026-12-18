// @vitest-environment node
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { zeroAddress, type Address } from "viem"
import { createPace } from "@obsidion/core/cadence"
import type { Holding } from "@obsidion/core/oxide"
import { RATE_SCALE, RATE_WINDOW_BLOCKS } from "@obsidion/core/savingsRate"
import {
  HOLDING_PRICE_EVERY_MS,
  holdingPrices,
} from "../../../src/core/services/holdings/holdingFigures"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { FakeL1 } from "../../oxide/pipeline/fakeL1"

const ONE = 10n ** 18n
const vault = (n: number) => `0x${String(n).padStart(2, "0").repeat(20)}` as Address
/** The vaults' asset: 6 decimals, as USDC under a Psm holding. */
const ASSET = vault(99)
const holdingOn = (address: string) => ({ held: { underlying: address } } as Pick<Holding, "held">)

/**
 * An L1 whose vaults' share price is `now` at the head and `then` before it, which counts the most
 * vaults whose price it is answering at once.
 */
function vaultL1(vaults: Address[], now: bigint, then = ONE, head = 1_000_000n) {
  const l1 = new FakeL1({ factory: zeroAddress, table: zeroAddress, portals: [] })
  l1.head = head
  l1.token(ASSET, "USDC", 6)
  for (const v of vaults) {
    l1.vault(v, 18, (block) => (block === head ? now : then), ASSET)
    l1.symbols.set(v.toLowerCase(), "svUSDC")
  }
  const reading = new Set<string>()
  let mostAtOnce = 0
  l1.before = async (call) => {
    if (call.fn !== "convertToAssets") return
    reading.add(call.to!)
    mostAtOnce = Math.max(mostAtOnce, reading.size)
    await new Promise((resolve) => setTimeout(resolve, 1))
    reading.delete(call.to!)
  }
  return { l1, mostAtOnce: () => mostAtOnce }
}

function world(l1: FakeL1) {
  let t = 1_000
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => t })
  return {
    prices: holdingPrices(
      query,
      () => l1.client,
      () => t,
    ),
    pass: (ms: number) => (t += ms),
  }
}

/** The head, decimals, asset, symbol and price reads `l1` has answered. */
const readsOf = (l1: FakeL1) => [
  l1.count({ method: "eth_blockNumber" }),
  l1.count({ fn: "decimals" }),
  l1.count({ fn: "asset" }),
  l1.count({ fn: "symbol" }),
  l1.count({ fn: "convertToAssets" }),
]

const GROWN = (1001n * ONE) / 1000n
const HEAD = 1_000_000n

describe("holdingPrices", () => {
  it("reads the head once a pass and three holdings at a time; the decimals and the symbols once", async () => {
    const vaults = [1, 2, 3, 4, 5].map(vault)
    const { l1, mostAtOnce } = vaultL1(vaults, GROWN)
    const { prices, pass } = world(l1)
    const read = () => Promise.all(vaults.map((v) => prices(holdingOn(v)).read()))

    const first = await read()
    expect(first).toMatchObject(
      vaults.map(() => ({
        sharePrice: GROWN,
        shareDecimals: 18,
        shareSymbol: "svUSDC",
        assetDecimals: 6,
        assetSymbol: "USDC",
      })),
    )
    // Each vault's share and asset decimals, its asset, and both symbols.
    expect(readsOf(l1)).toEqual([1, 10, 5, 10, 10])
    expect(mostAtOnce()).toBe(3)

    await read()
    expect(readsOf(l1)).toEqual([1, 10, 5, 10, 10])

    pass(HOLDING_PRICE_EVERY_MS)
    await read()
    expect(readsOf(l1)).toEqual([2, 10, 5, 10, 20])
  })

  it.each([
    {
      case: "a falling price is negative",
      then: ONE,
      now: (999n * ONE) / 1000n,
      rate: 0.999 ** 52 - 1,
    },
    { case: "a zero earlier price has none", then: 0n, now: GROWN },
    { case: "a failed earlier read has none", then: ONE, now: GROWN, pruned: true },
    {
      case: "a vault younger than a window has none",
      then: ONE,
      now: GROWN,
      deployedAt: HEAD - RATE_WINDOW_BLOCKS + 1n,
    },
    {
      case: "a chain younger than a window has none",
      then: ONE,
      now: GROWN,
      head: RATE_WINDOW_BLOCKS,
    },
  ])("rate: $case", async ({ then, now, rate, pruned, deployedAt, head = HEAD }) => {
    const { l1 } = vaultL1([vault(1)], now, then, head)
    if (pruned) l1.failing = (call) => call.block === HEAD - RATE_WINDOW_BLOCKS
    if (deployedAt) l1.deployedAt.set(vault(1), deployedAt)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const price = await world(l1)
      .prices(holdingOn(vault(1)))
      .read()
    // Only a read that failed is logged; a vault with no price a window back is a state.
    expect(warn).toHaveBeenCalledTimes(pruned ? 1 : 0)

    expect(price).toMatchObject({ sharePrice: now, shareDecimals: 18, readAt: 1_000 })
    if (rate === undefined) expect(price.rate).toBeUndefined()
    else expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(rate, 12)
    // The latest price, and the price a window before the head when the chain is that old.
    expect(l1.calls.filter((c) => c.fn === "convertToAssets").map((c) => c.block)).toEqual(
      head > RATE_WINDOW_BLOCKS ? [undefined, head - RATE_WINDOW_BLOCKS] : [undefined],
    )
  })

  it("fails a holding whose head or price read fails, and the next pass retries it in budget", async () => {
    const vaults = [1, 2, 3, 4].map(vault)
    const { l1, mostAtOnce } = vaultL1(vaults, GROWN)
    const { prices, pass } = world(l1)
    const read = async () =>
      (await Promise.allSettled(vaults.map((v) => prices(holdingOn(v)).read()))).map(
        (r) => r.status,
      )
    const spent = async (expected: string[]) => {
      const before = readsOf(l1)
      expect(await read()).toEqual(expected)
      return readsOf(l1).map((n, i) => n - before[i]!)
    }
    const ALL = vaults.map(() => "fulfilled")

    l1.failing = (call) => call.method === "eth_blockNumber"
    await spent(vaults.map(() => "rejected"))
    l1.failing = () => false
    // The head is read again; the decimals, asset and symbol read beside the failed head are not.
    expect(await spent(ALL)).toEqual([1, 0, 0, 0, 8])
    expect(l1.count({ fn: "decimals" })).toBe(8)

    pass(HOLDING_PRICE_EVERY_MS)
    l1.failing = (call) => call.to === vaults[0] && call.fn === "convertToAssets" && !call.block
    expect(await spent(["rejected", ...ALL.slice(1)])).toEqual([1, 0, 0, 0, 8])
    expect(prices(holdingOn(vaults[0]!)).get()).toMatchObject({
      status: "ready",
      value: { sharePrice: GROWN },
      error: expect.anything(),
    })
    expect(mostAtOnce()).toBe(3)
  })
})
