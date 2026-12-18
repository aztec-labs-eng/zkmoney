// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { DepositTokenOption, InvestLineFigures } from "@obsidion/front-core/headless"
import { selectInvestActions } from "../../../src/flows/invest/investActions"

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const ETH_COIN = {
  address: NATIVE,
  symbol: "ETH",
  decimals: 18,
  settlesIn: WETH,
  swapped: true,
} as DepositTokenOption
const TOKENS = { options: [ETH_COIN] }
const SETTLED = { named: true, claimPending: false, depositOwed: false }

const line = (over: Partial<InvestLineFigures> = {}) =>
  ({
    asset: { held: { underlying: WETH }, trade: {} },
    delisted: false,
    units: 10n ** 17n,
    ...over,
  } as InvestLineFigures)

describe("selectInvestActions", () => {
  it("opens the deposit sheet and offers a withdrawal for a held, listed asset", () => {
    expect(selectInvestActions(line(), TOKENS, SETTLED, true)).toEqual({
      buy: true,
      sell: true,
      deposit: "sheet",
      withdraw: true,
    })
  })

  it.each([
    ["claiming its name", { claimPending: true }],
    ["owing its registration", { depositOwed: true }],
    ["unnamed", { named: false }],
  ])("sends an account %s to the deposit page", (_, over) => {
    expect(selectInvestActions(line(), TOKENS, { ...SETTLED, ...over }, true).deposit).toBe("page")
  })

  it.each([
    ["a delisted asset", line({ delisted: true }), TOKENS],
    [
      "an asset no deposit coin lands in",
      line({ asset: { held: { underlying: DAI } } } as never),
      TOKENS,
    ],
    ["deposit tokens still unread", line(), undefined],
    ["no line", undefined, TOKENS],
  ])("offers no deposit for %s", (_, at, tokens) => {
    expect(selectInvestActions(at, tokens, SETTLED, true).deposit).toBeUndefined()
  })

  it.each([
    ["listed and held: Buy and Sell", line(), true, { buy: true, sell: true }],
    ["none held: Buy, no Sell", line({ units: 0n }), true, { buy: true, sell: false }],
    ["delisted: Sell, no Buy", line({ delisted: true }), true, { buy: false, sell: true }],
    [
      "no trade named for the asset: neither",
      line({ asset: { held: { underlying: WETH } } } as never),
      true,
      { buy: false, sell: false },
    ],
    ["a session that quotes no trades: neither", line(), false, { buy: false, sell: false }],
    ["no line: neither", undefined, true, { buy: false, sell: false }],
  ])("%s", (_, at, quotes, expected) => {
    expect(selectInvestActions(at, TOKENS, SETTLED, quotes)).toMatchObject(expected)
  })

  it("offers no withdrawal while nothing is held", () => {
    expect(selectInvestActions(line({ units: 0n }), TOKENS, SETTLED, true).withdraw).toBe(false)
    expect(selectInvestActions(line({ units: undefined }), TOKENS, SETTLED, true).withdraw).toBe(
      false,
    )
  })
})
