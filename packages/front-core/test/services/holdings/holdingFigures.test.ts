// @vitest-environment node
import { describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import type { Holding } from "@obsidion/core/oxide"
import {
  HOLDING_PRICE_EVERY_MS,
  RATE_SCALE,
  RATE_WINDOW_BLOCKS,
  holdingPrices,
  selectHoldingFigures,
} from "../../../src/core/services/holdings/holdingFigures"
import type { HoldingPrice, HoldingsL1 } from "../../../src/core/services/holdings/holdingFigures"
import type { LedgerMove } from "../../../src/engine/holdingLedger"
import { queries } from "../../../src/engine/query"
import type { QueryState } from "../../../src/engine/query"
import { memoryStore } from "../../../src/engine/store"

const ONE = 10n ** 18n
const HEAD = 1_000_000n
const vault = (n: number) => `0x${String(n).padStart(2, "0").repeat(20)}`
const holdingOn = (address: string) => ({ held: { underlying: address } } as Pick<Holding, "held">)

interface Call {
  functionName: string
  address: string
  blockNumber?: bigint
}

/**
 * An L1 client that answers a vault's share price now and a window ago, and records every call and
 * the most vaults it read at once.
 */
function fakeL1(prices: (address: string) => { now: bigint; then: bigint }, head = HEAD) {
  const calls: Call[] = []
  const reading = new Map<string, number>()
  let mostAtOnce = 0
  const l1 = {
    getBlockNumber: async () => {
      calls.push({ functionName: "getBlockNumber", address: "" })
      return head
    },
    readContract: async ({ functionName, address, blockNumber }: Call) => {
      calls.push({ functionName, address, ...(blockNumber === undefined ? {} : { blockNumber }) })
      if (functionName === "decimals") return 18
      reading.set(address, (reading.get(address) ?? 0) + 1)
      mostAtOnce = Math.max(mostAtOnce, reading.size)
      await new Promise((resolve) => setTimeout(resolve, 1))
      const left = reading.get(address)! - 1
      if (left === 0) reading.delete(address)
      else reading.set(address, left)
      const price = prices(address)
      return blockNumber === head ? price.now : price.then
    },
  }
  return {
    l1: l1 as unknown as HoldingsL1,
    calls,
    count: (name: string) => calls.filter((c) => c.functionName === name).length,
    mostAtOnce: () => mostAtOnce,
  }
}

function world(l1: HoldingsL1) {
  let t = 1_000
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => t })
  return {
    prices: holdingPrices(query, l1, () => t),
    pass: (ms: number) => (t += ms),
  }
}

const STEADY = () => ({ now: (1001n * ONE) / 1000n, then: ONE })

describe("holdingPrices", () => {
  it("reads the head once a pass and three holdings at a time; the decimals once", async () => {
    const fake = fakeL1(STEADY)
    const { prices, pass } = world(fake.l1)
    const holdings = [1, 2, 3, 4, 5].map((n) => holdingOn(vault(n)))
    const read = () => Promise.all(holdings.map((h) => prices(h).read()))

    const first = await read()
    expect(first.map((p) => p.sharePrice)).toEqual(holdings.map(() => (1001n * ONE) / 1000n))
    expect([fake.count("getBlockNumber"), fake.count("decimals")]).toEqual([1, 5])
    expect(fake.count("convertToAssets")).toBe(10)
    expect(fake.mostAtOnce()).toBe(3)

    await read()
    expect(fake.calls).toHaveLength(16)

    pass(HOLDING_PRICE_EVERY_MS)
    await read()
    expect([fake.count("getBlockNumber"), fake.count("decimals")]).toEqual([2, 5])
    expect(fake.count("convertToAssets")).toBe(20)
  })

  it("compounds the share price's growth over a window into a yearly rate, both read at the head", async () => {
    const fake = fakeL1(STEADY)
    const price = await world(fake.l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(1.001 ** 52 - 1, 12)
    expect(price).toMatchObject({ shareDecimals: 18, readAt: 1_000 })
    expect(
      fake.calls.filter((c) => c.functionName === "convertToAssets").map((c) => c.blockNumber),
    ).toEqual([HEAD, HEAD - RATE_WINDOW_BLOCKS])
  })

  it("reads a falling share price as a negative rate", async () => {
    const fake = fakeL1(() => ({ now: (999n * ONE) / 1000n, then: ONE }))
    const price = await world(fake.l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(0.999 ** 52 - 1, 12)
  })

  it("prices a holding with no rate before the chain is a window old, or when the rate's read fails", async () => {
    const young = fakeL1(STEADY, RATE_WINDOW_BLOCKS)
    const price = await world(young.l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(price.rate).toBeUndefined()
    expect(young.count("convertToAssets")).toBe(1)

    const pruned = fakeL1(STEADY)
    const readContract = pruned.l1.readContract
    pruned.l1.readContract = ((args: Call) =>
      args.blockNumber === HEAD - RATE_WINDOW_BLOCKS
        ? Promise.reject(new Error("missing trie node"))
        : readContract(args as never)) as HoldingsL1["readContract"]
    const kept = await world(pruned.l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(kept).toMatchObject({ sharePrice: (1001n * ONE) / 1000n })
    expect(kept.rate).toBeUndefined()
  })
})

describe("selectHoldingFigures", () => {
  const SCOPE = "s"
  const line = { l2Token: "0xAB", holdingIds: ["fea-sky-v5", "fea-sky-v6"] }
  const price: HoldingPrice = {
    sharePrice: (107n * ONE) / 100n,
    shareDecimals: 18,
    rate: RATE_SCALE / 20n,
    readAt: 1,
  }
  const ready: QueryState<HoldingPrice> = { status: "ready", value: price, refreshing: false }
  const balances = (atomic: bigint) => ({
    records: [{ scope: SCOPE, token: "0xab", atomic }],
    loaded: true,
    failed: false,
  })
  const moveIn = (holdingId: string, cost: bigint, shares: bigint): LedgerMove => ({
    id: holdingId,
    holdingId,
    direction: "in",
    amount: cost,
    phase: "claimed",
    quote: { conversionOut: cost },
    deposit: { amount: shares },
    startTime: 0,
    endTime: 1,
  })
  const moves = [
    moveIn("fea-sky-v5", 100n * ONE, 100n * ONE),
    moveIn("fea-sky-v6", 7n * ONE, 5n * ONE),
    moveIn("fea-vault-v6", 50n * ONE, 50n * ONE),
  ]

  it("values the shares at the price, and earns on the moves of every holding on the token", () => {
    expect(
      selectHoldingFigures(line, ready, balances(105n * ONE), SCOPE, moves, new Map()),
    ).toEqual({
      shares: 105n * ONE,
      rate: RATE_SCALE / 20n,
      value: (11235n * ONE) / 100n,
      earned: (11235n * ONE) / 100n - 107n * ONE,
      earnedPending: false,
    })
  })

  it("keeps a price through a failed re-read, and has no value before the price or the shares", () => {
    const kept = { ...ready, error: new Error("down") }
    const held = balances(105n * ONE)
    expect(selectHoldingFigures(line, kept, held, SCOPE, moves, new Map()).value).toBe(
      (11235n * ONE) / 100n,
    )
    const failed: QueryState<HoldingPrice> = { status: "failed", error: new Error("down") }
    expect(selectHoldingFigures(line, failed, held, SCOPE, moves, new Map())).toEqual({
      shares: 105n * ONE,
      earnedPending: false,
    })
    const unread = { records: [], loaded: false, failed: false }
    expect(selectHoldingFigures(line, ready, unread, SCOPE, moves, new Map())).toEqual({
      rate: RATE_SCALE / 20n,
      earnedPending: false,
    })
  })
})
