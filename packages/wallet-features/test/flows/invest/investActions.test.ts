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
    asset: { held: { underlying: WETH } },
    delisted: false,
    units: 10n ** 17n,
    ...over,
  } as InvestLineFigures)

describe("selectInvestActions", () => {
  it("opens the deposit sheet and offers a withdrawal for a held, listed asset", () => {
    expect(selectInvestActions(line(), TOKENS, SETTLED)).toEqual({
      deposit: "sheet",
      withdraw: true,
    })
  })

  it.each([
    ["claiming its name", { claimPending: true }],
    ["owing its registration", { depositOwed: true }],
    ["unnamed", { named: false }],
  ])("sends an account %s to the deposit page", (_, over) => {
    expect(selectInvestActions(line(), TOKENS, { ...SETTLED, ...over }).deposit).toBe("page")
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
    expect(selectInvestActions(at, tokens, SETTLED).deposit).toBeUndefined()
  })

  it("offers no withdrawal while nothing is held", () => {
    expect(selectInvestActions(line({ units: 0n }), TOKENS, SETTLED).withdraw).toBe(false)
    expect(selectInvestActions(line({ units: undefined }), TOKENS, SETTLED).withdraw).toBe(false)
  })
})
