// @vitest-environment node
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import type { BalanceEntry, RecordSet } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { selectInvestLine } from "../../../src/features/invest/investLine"
import type { SavingsPriceRead } from "../../../src/session/pageChain"
import { skyHolding, spotHolding } from "../../support/holdings"

const SCOPE = "sandbox:0xacc"
const WAD = 10n ** 18n
const ASSET = spotHolding({ l2Token: `0x${"b5".repeat(32)}`, underlying: `0x${"d5".repeat(20)}` })
const SKY = skyHolding({ l2Token: `0x${"b2".repeat(32)}` })
const deployment: DeploymentHoldings = { holdings: [SKY, ASSET], rejected: [] }
const ready = <T>(value: T) => ({ status: "ready", value, refreshing: false } as const)
const price: SavingsPriceRead = {
  holding: ASSET,
  sharePrice: WAD,
  shareDecimals: 18,
  shareSymbol: "WETH",
  assetDecimals: 18,
  assetSymbol: "WETH",
  usdPerAsset: 3000n * WAD,
  readAt: 1,
}
const holding = (token: string, atomic: bigint): RecordSet<BalanceEntry> => ({
  records: [{ scope: SCOPE, token, atomic, readAt: 1 } as BalanceEntry],
  loaded: true,
  failed: false,
})

describe("selectInvestLine", () => {
  it("values a listed asset's units at its dollar price, with no return until it is priced in dollars", () => {
    const balances = holding(ASSET.l2Token, WAD / 2n)
    const { lines } = selectInvestLine(
      ["asset"],
      ready(deployment),
      ready([price]),
      balances,
      SCOPE,
    )
    expect(lines).toEqual([
      {
        line: expect.objectContaining({ id: "asset", exitOnly: false }),
        price,
        units: WAD / 2n,
        usd: 1500n * 10n ** 18n,
      },
    ])
  })

  it("shows nothing for a profile with no Invest, Savings shares held or not", () => {
    const balances = holding(SKY.l2Token, WAD)
    expect(
      selectInvestLine(undefined, ready(deployment), ready([]), balances, SCOPE).lines,
    ).toEqual([])
  })
})
