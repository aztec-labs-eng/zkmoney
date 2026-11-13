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
  it("values a listed asset's units at its dollar price", () => {
    const balances = holding(ASSET.l2Token, WAD / 2n)
    const { lines, hydrated } = selectInvestLine(
      ["asset"],
      ready(deployment),
      ready([price]),
      balances,
      SCOPE,
    )
    expect(hydrated).toBe(true)
    expect(lines).toEqual([
      {
        line: expect.objectContaining({ id: "asset", exitOnly: false }),
        price,
        units: WAD / 2n,
        usd: 1500n * 10n ** 18n,
      },
    ])
  })

  it("reads no Invest for a profile with none, but unknown while the holdings are unread", () => {
    const balances = holding(SKY.l2Token, WAD)
    const skyOnly = ready({ holdings: [SKY], rejected: [] })
    const none = selectInvestLine(undefined, skyOnly, ready([]), balances, SCOPE)
    expect(none).toEqual({ lines: [], hydrated: true })
    const failed = { status: "failed", error: new Error("down") } as const
    expect(selectInvestLine(["asset"], failed, ready([]), balances, SCOPE).hydrated).toBe(false)
  })

  it("is unknown while an unlisted asset's units are unread, as the account may hold it", () => {
    const balances = holding(SKY.l2Token, WAD)
    const line = selectInvestLine(undefined, ready(deployment), ready([]), balances, SCOPE)
    expect(line).toEqual({ lines: [], hydrated: false })
  })
})
