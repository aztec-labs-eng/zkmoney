// @vitest-environment node
import { describe, expect, it } from "vitest"
import { zeroAddress, type Address } from "viem"
import { createPace } from "@obsidion/core/cadence"
import type { Holding } from "@obsidion/core/oxide"
import {
  HOLDING_PRICE_EVERY_MS,
  RATE_SCALE,
  RATE_WINDOW_BLOCKS,
  holdingPrices,
  selectHoldingFigures,
} from "../../../src/core/services/holdings/holdingFigures"
import type { HoldingPrice } from "../../../src/core/services/holdings/holdingFigures"
import type { LedgerMove } from "../../../src/engine/holdingLedger"
import { queries } from "../../../src/engine/query"
import type { QueryState } from "../../../src/engine/query"
import { memoryStore } from "../../../src/engine/store"
import { FakeL1 } from "../../oxide/pipeline/fakeL1"

const ONE = 10n ** 18n
const vault = (n: number) => `0x${String(n).padStart(2, "0").repeat(20)}` as Address
const holdingOn = (address: string) => ({ held: { underlying: address } } as Pick<Holding, "held">)

/**
 * An L1 whose vaults' share price is `now` at the head and `then` before it, which counts the most
 * vaults whose price it is answering at once.
 */
function vaultL1(vaults: Address[], now: bigint, then = ONE, head = 1_000_000n) {
  const l1 = new FakeL1({ factory: zeroAddress, table: zeroAddress, portals: [] })
  l1.head = head
  for (const v of vaults) l1.vault(v, 18, (block) => (block === head ? now : then))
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
    prices: holdingPrices(query, l1.client, () => t),
    pass: (ms: number) => (t += ms),
  }
}

const GROWN = (1001n * ONE) / 1000n

describe("holdingPrices", () => {
  it("reads the head once a pass and three holdings at a time; the decimals once", async () => {
    const vaults = [1, 2, 3, 4, 5].map(vault)
    const { l1, mostAtOnce } = vaultL1(vaults, GROWN)
    const { prices, pass } = world(l1)
    const read = () => Promise.all(vaults.map((v) => prices(holdingOn(v)).read()))
    const reads = () => [
      l1.count({ method: "eth_blockNumber" }),
      l1.count({ fn: "decimals" }),
      l1.count({ fn: "convertToAssets" }),
    ]

    const first = await read()
    expect(first.map((p) => p.sharePrice)).toEqual(vaults.map(() => GROWN))
    expect(reads()).toEqual([1, 5, 10])
    expect(mostAtOnce()).toBe(3)

    await read()
    expect(reads()).toEqual([1, 5, 10])

    pass(HOLDING_PRICE_EVERY_MS)
    await read()
    expect(reads()).toEqual([2, 5, 20])
  })

  it("compounds the share price's growth over a window into a yearly rate, both read at the head", async () => {
    const { l1 } = vaultL1([vault(1)], GROWN)
    const price = await world(l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(1.001 ** 52 - 1, 12)
    expect(price).toMatchObject({ shareDecimals: 18, readAt: 1_000 })
    expect(l1.calls.filter((c) => c.fn === "convertToAssets").map((c) => c.block)).toEqual([
      l1.head,
      l1.head - RATE_WINDOW_BLOCKS,
    ])
  })

  it("reads a falling share price as a negative rate", async () => {
    const { l1 } = vaultL1([vault(1)], (999n * ONE) / 1000n)
    const price = await world(l1)
      .prices(holdingOn(vault(1)))
      .read()
    expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(0.999 ** 52 - 1, 12)
  })

  it("prices a holding with no rate before the chain is a window old, or when the rate's read fails", async () => {
    const young = vaultL1([vault(1)], GROWN, ONE, RATE_WINDOW_BLOCKS).l1
    const price = await world(young)
      .prices(holdingOn(vault(1)))
      .read()
    expect(price.rate).toBeUndefined()
    expect(young.count({ fn: "convertToAssets" })).toBe(1)

    const pruned = vaultL1([vault(1)], GROWN).l1
    pruned.failing = (call) => call.block === pruned.head - RATE_WINDOW_BLOCKS
    const kept = await world(pruned)
      .prices(holdingOn(vault(1)))
      .read()
    expect(kept).toMatchObject({ sharePrice: GROWN })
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
