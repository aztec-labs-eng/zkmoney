import { describe, expect, it } from "vitest"
import { defillamaPrices } from "../../../src/engine/prices/assetPrices"

const COIN = "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const BASE = "/svc/prices"
const signal = new AbortController().signal

/** DefiLlama's coins API over `answers`, by path and query; any other request is a 404. */
const serving =
  (answers: Record<string, unknown>): typeof fetch =>
  (input) => {
    const path = String(input).slice(BASE.length)
    return Promise.resolve(
      path in answers && String(input).startsWith(BASE)
        ? Response.json(answers[path])
        : new Response("not found", { status: 404 }),
    )
  }

const coins = (value: unknown) => ({ coins: { [COIN]: value } })
/** 2026-12-14 13:12:24 UTC, in ms. */
const NOW = 1797253944_500
const reads = (answers: Record<string, unknown>) =>
  defillamaPrices(BASE, () => NOW, serving(answers))

describe("defillamaPrices", () => {
  it("reads a coin's price as a whole number of 1e-8 dollars, with when it was priced", async () => {
    const answers = {
      [`/prices/current/${COIN}`]: coins({ price: 1451.059000126213, timestamp: 1797252596 }),
    }

    expect(await reads(answers).price(COIN, signal)).toEqual({
      usd: 145105900013n,
      at: 1797252596,
    })
  })

  it("prices a coin whatever the case the source answers its address in", async () => {
    const answers = {
      [`/prices/current/${COIN}`]: { coins: { [COIN.toLowerCase()]: { price: 2, timestamp: 1 } } },
    }

    expect((await reads(answers).price(COIN, signal)).usd).toBe(200000000n)
  })

  it("reads the day's change in hundredths of a percent, as of the minute", async () => {
    const answers = {
      [`/percentage/${COIN}?period=24h&timestamp=1797253920`]: coins(-1.5929989633430703),
    }

    expect(await reads(answers).dayChange(COIN, signal)).toBe(-159)
  })

  it.each([
    ["1H", "period=5m&span=12&start=1797250500"],
    ["1D", "period=1h&span=24&start=1797170400"],
    ["1W", "period=4h&span=42&start=1796659200"],
    ["1M", "period=1d&span=30&start=1794700800"],
    ["1Y", "period=1w&span=52&start=1766016000"],
  ] as const)(
    "reads the %s chart oldest first, ending in the period now is in",
    async (timeframe, query) => {
      const prices = [
        { timestamp: 100, price: 0.5 },
        { timestamp: 200, price: 0.00000012 },
      ]
      const answers = { [`/chart/${COIN}?${query}`]: coins({ prices }) }

      expect(await reads(answers).chart(COIN, timeframe, signal)).toEqual([
        { usd: 50000000n, at: 100 },
        { usd: 12n, at: 200 },
      ])
    },
  )

  it.each([
    ["a coin the source does not price", { coins: {} }],
    ["an answer with no coins", null],
    ["a price of zero", coins({ price: 0, timestamp: 1 })],
    ["a price too small to hold", coins({ price: 4e-9, timestamp: 1 })],
    ["a price no token has", coins({ price: 1e21, timestamp: 1 })],
    ["a price that is no number", coins({ price: "1451", timestamp: 1 })],
    ["a price with no timestamp", coins({ price: 1451 })],
  ])("fails as price.unavailable on %s", async (_name, answer) => {
    const answers = { [`/prices/current/${COIN}`]: answer }

    await expect(reads(answers).price(COIN, signal)).rejects.toMatchObject({
      code: "price.unavailable",
    })
  })

  it("fails as price.unavailable when the source refuses, is unreachable or answers no JSON", async () => {
    const unreachable: typeof fetch = () => Promise.reject(new TypeError("fetch failed"))
    const html: typeof fetch = () => Promise.resolve(new Response("<html>"))
    const unavailable = { code: "price.unavailable" }

    await expect(reads({}).price(COIN, signal)).rejects.toMatchObject(unavailable)
    await expect(
      defillamaPrices(BASE, () => NOW, unreachable).price(COIN, signal),
    ).rejects.toMatchObject(unavailable)
    await expect(
      defillamaPrices(BASE, () => NOW, html).dayChange(COIN, signal),
    ).rejects.toMatchObject(unavailable)
  })

  it.each([null, 7, "n/a"])(
    "fails as price.unavailable when the source answers %j for the coin",
    async (answer) => {
      const chart = `/chart/${COIN}?period=1h&span=24&start=1797170400`
      const answers = { [`/prices/current/${COIN}`]: coins(answer), [chart]: coins(answer) }
      const unavailable = { code: "price.unavailable" }

      await expect(reads(answers).price(COIN, signal)).rejects.toMatchObject(unavailable)
      await expect(reads(answers).chart(COIN, "1D", signal)).rejects.toMatchObject(unavailable)
    },
  )

  it("fails as price.unavailable on a chart with no points, or one bad point", async () => {
    const path = `/chart/${COIN}?period=1h&span=24&start=1797170400`
    const bad = [{ timestamp: 1, price: 1 }, { timestamp: 2 }]

    for (const prices of [[], bad, undefined]) {
      await expect(
        reads({ [path]: coins({ prices }) }).chart(COIN, "1D", signal),
      ).rejects.toMatchObject({ code: "price.unavailable" })
    }
  })
})
