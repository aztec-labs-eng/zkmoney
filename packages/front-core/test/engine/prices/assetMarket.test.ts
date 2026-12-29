import { describe, expect, it } from "vitest"
import { coinmarketcapMarket } from "../../../src/engine/prices/assetMarket"

const BASE = "/svc/market"
const ID = 1027
const signal = new AbortController().signal

const answering =
  (body: unknown, status = 200): typeof fetch =>
  (input) =>
    Promise.resolve(
      String(input) === `${BASE}/v2/cryptocurrency/quotes/latest?id=${ID}`
        ? Response.json(body, { status })
        : new Response("not found", { status: 404 }),
    )

const quote = (usd: Record<string, unknown>, supply: unknown = 120_694_982.1) => ({
  data: { [ID]: { id: ID, total_supply: supply, quote: { USD: usd } } },
})
const USD = {
  market_cap: 211_912_345_678.904,
  volume_24h: 13_104_567_890.1,
  fully_diluted_market_cap: 211_912_345_679,
}

describe("coinmarketcapMarket", () => {
  it("reads an asset's market figures in hundredths", async () => {
    expect(await coinmarketcapMarket(BASE, answering(quote(USD)))(ID, signal)).toEqual({
      marketCapUsd: 21191234567890n,
      volume24hUsd: 1310456789010n,
      fullyDilutedUsd: 21191234567900n,
      totalSupply: 12069498210n,
    })
  })

  it.each([
    ["an id it does not quote", { data: {} }, 200],
    ["a figure that is no number", quote({ ...USD, market_cap: null }), 200],
    ["a supply of zero", quote(USD, 0), 200],
    ["a refusal", { status: { error_code: 1001 } }, 401],
  ])("fails as price.unavailable on %s", async (_name, body, status) => {
    await expect(
      coinmarketcapMarket(BASE, answering(body, status))(ID, signal),
    ).rejects.toMatchObject({ code: "price.unavailable" })
  })
})
