// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import {
  memoryStore,
  MOVE_QUOTE_STALE_MS,
  queries,
  WalletError,
  type MoveDirection,
  type MoveQuote,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { movePrices, type MovePriceRequest } from "../../../src/flows/savings/movePrice"

const ONE = 10n ** 18n

/** A rail quote whose vault side lands `net`, in an 18-decimal asset. */
const landing = (net: bigint): MoveQuote => ({
  routed: net,
  relayerTip: 0n,
  conversionOut: net,
  conversionMinOut: net,
  expectedOut: net,
  minOut: net,
  withdrawalFee: 0n,
})

/** The move-in price over a rail that answers each amount with `answer`, and the amounts it was asked. */
const pricing = (answer: (amount: bigint) => Promise<MoveQuote>) => {
  const asked: bigint[] = []
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const moveQuote = query<[string, MoveDirection, bigint], MoveQuote>("moveQuote", {
    load: (_line, _direction, amount) => {
      asked.push(amount)
      return answer(amount)
    },
  })
  return { price: movePrices(query, { moveQuote, vaultSwapQuote: null }), asked }
}

const MOVE_IN: MovePriceRequest = {
  line: "fea-sky",
  direction: "in",
  burn: 10n * ONE,
  feeOnTop: true,
  assetDecimals: 18,
}

describe("a move in's price", () => {
  it("burns the tips a quote refused on top of the move", async () => {
    const tips = 3n * ONE
    const { price, asked } = pricing(async (amount) => {
      if (amount < MOVE_IN.burn + tips)
        throw new WalletError("move.tipsExceedAmount", undefined, { data: { tips: String(tips) } })
      return landing(amount - tips)
    })
    const priced = await price(MOVE_IN).read()
    expect(priced.amount).toBe(13n * ONE)
    expect(priced.net).toBe(MOVE_IN.burn)
    expect(asked).toEqual([10n * ONE, 13n * ONE])
  })

  it("prices a refused burn again as it stands, without burning the fee on top again", async () => {
    const { price, asked } = pricing(async (amount) => landing(amount - 3n * ONE))
    const priced = await price({ ...MOVE_IN, requote: 12n * ONE }).read()
    expect(priced.amount).toBe(12n * ONE)
    expect(priced.net).toBe(9n * ONE)
    expect(asked).toEqual([12n * ONE])
  })

  it("fails at once on a refusal that names no tips", async () => {
    const { price, asked } = pricing(async () => {
      throw new WalletError("move.overspent")
    })
    await expect(price(MOVE_IN).read()).rejects.toMatchObject({ code: "move.overspent" })
    expect(asked).toEqual([10n * ONE])
  })

  it("reads the rail again once its price is older than a quote stays good", async () => {
    let at = 1_000
    const asked: bigint[] = []
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => at,
    })
    const moveQuote = query<[string, MoveDirection, bigint], MoveQuote>("moveQuote", {
      load: async (_line, _direction, amount) => {
        asked.push(amount)
        return landing(amount)
      },
      stale: MOVE_QUOTE_STALE_MS,
    })
    const price = movePrices(query, { moveQuote, vaultSwapQuote: null })
    const flat = { ...MOVE_IN, feeOnTop: false }
    await price(flat).read()
    await price(flat).read()
    expect(asked).toHaveLength(1)
    at += MOVE_QUOTE_STALE_MS + 1
    await price(flat).read()
    expect(asked).toHaveLength(2)
  })

  it("prices again from the rail once a quote it reused goes stale", async () => {
    let at = 1_000
    const asked: bigint[] = []
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => at,
    })
    const moveQuote = query<[string, MoveDirection, bigint], MoveQuote>("moveQuote", {
      load: async (_line, _direction, amount) => {
        asked.push(amount)
        return landing(amount)
      },
      stale: MOVE_QUOTE_STALE_MS,
    })
    const price = movePrices(query, { moveQuote, vaultSwapQuote: null })
    const flat = { ...MOVE_IN, feeOnTop: false }
    const again = { ...flat, requote: flat.burn }
    await price(flat).read()
    at += MOVE_QUOTE_STALE_MS - 1
    await price(again).read()
    expect(asked).toHaveLength(1)
    at += 2
    await price(again).read()
    expect(asked).toHaveLength(2)
  })
})

describe("a move out's price", () => {
  it("counts the tip the route took in shares as part of the fee", async () => {
    const quote = { ...landing(9n * ONE), relayerTip: ONE, burnOut: 10n * ONE }
    const { price } = pricing(async () => quote)
    const request = { ...MOVE_IN, direction: "out" as const, feeOnTop: false }
    const priced = await price(request).read()
    expect(priced).toMatchObject({ value: 10n * ONE, net: 9n * ONE, fee: ONE })
  })
})
