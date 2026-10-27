import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  GoldPriceMismatchError,
  assertGoldPricePortal,
  goldUsdValuation,
  goldUsdValue,
  resolveGold,
} from "../../../src/core/services/gold/goldDeployment"
import { checkPublicLimit } from "../../../src/core/services/limits/amountLimits"
import { depositRows } from "../../../src/oxide/depositTokenRoutes"

const DAI = "0x00000000000000000000000000000000000000d1"
const XAUT = "0x00000000000000000000000000000000000000d3"
const MAIN_PORTAL = "0x00000000000000000000000000000000000000aa"
const GOLD_PORTAL = "0x00000000000000000000000000000000000000cc"
const GOLD_PRICE = "0x00000000000000000000000000000000000000f9"
const l1 = (byte: string) => `0x${byte.repeat(20)}`
const l2 = (byte: string) => `0x${byte.repeat(32)}`

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: l1(`e${byte[1]}`),
  withdrawalSubsidy: l1(`c${byte[1]}`),
})

const goldFeature = (
  contracts: Record<string, string> = { goldUsdPrice: GOLD_PRICE },
  gold = "brg-xaut-sandbox",
) => ({
  "fea-gold-sandbox": { project: "gold", bridges: { gold }, contracts },
})

/** The sandbox's one deployment: XAUt, then DAI, the fee token. */
function deploymentWith(extra: Record<string, unknown>) {
  const doc = {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-10-20T00:00:00.000Z",
        updatedAt: "2026-10-20T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        feeToken: DAI,
        ...extra,
        bridges: [bridge("xaut", XAUT, GOLD_PORTAL, "a3"), bridge("dai", DAI, MAIN_PORTAL, "a1")],
      },
    ],
  }
  return pinnedOxideDeployment(doc, { portal: MAIN_PORTAL }).deployment
}

describe("resolveGold", () => {
  it("finds the bridge the gold feature binds and its price contract", () => {
    const gold = resolveGold(deploymentWith({ features: goldFeature() }))
    expect(gold?.feature).toBe("fea-gold-sandbox")
    expect(gold?.tuple.portal).toBe(GOLD_PORTAL)
    expect(gold?.tuple.token).toBe(XAUT)
    expect(gold?.price).toBe(GOLD_PRICE)
  })

  it("leaves Gold hidden on a deployment without the feature", () => {
    expect(resolveGold(deploymentWith({}))).toBeUndefined()
  })

  it("leaves Gold hidden when the feature binds no bridge of the deployment or lists no price", () => {
    expect(
      resolveGold(deploymentWith({ features: goldFeature(undefined, "brg-xaut-other") })),
    ).toBeUndefined()
    expect(resolveGold(deploymentWith({ features: goldFeature({}) }))).toBeUndefined()
    expect(
      resolveGold(deploymentWith({ features: goldFeature({ goldUsdPrice: l1("00") }) })),
    ).toBeUndefined()
  })
})

describe("depositRows", () => {
  it("keeps the gold row off Main's deposit surfaces", () => {
    const deployment = deploymentWith({ features: goldFeature() })
    const row = (index: number) => ({
      bridge: deployment.bridges[index]!,
      intents: {},
      txAmountCap: 1n,
    })
    const rows = depositRows({ deployment, rows: [row(0), row(1)] })
    expect(rows.main.map((r) => r.bridge.portal)).toEqual([MAIN_PORTAL])
    expect(rows.product.map((r) => [r.row.bridge.portal, r.feature.project, r.role])).toEqual([
      [GOLD_PORTAL, "gold", "gold"],
    ])
  })
})

describe("assertGoldPricePortal", () => {
  it("refuses a price contract of another Portal", () => {
    const gold = resolveGold(deploymentWith({ features: goldFeature() }))!
    expect(() =>
      assertGoldPricePortal(gold, GOLD_PORTAL.toUpperCase().replace("0X", "0x")),
    ).not.toThrow()
    expect(() => assertGoldPricePortal(gold, MAIN_PORTAL)).toThrow(GoldPriceMismatchError)
  })
})

describe("goldUsdValue", () => {
  it("values base units of a 6-decimal token at its whole-token price", () => {
    const ounce = 4_010_580_000_000_000_000_000n
    expect(goldUsdValue(1_000_000n, ounce, 6)).toBe(ounce)
    expect(goldUsdValue(250_000n, ounce, 6)).toBe(ounce / 4n)
    expect(goldUsdValue(0n, ounce, 6)).toBe(0n)
  })
})

describe("goldUsdValuation", () => {
  it("counts an ounce at its live price against the published USD limit", () => {
    const valuation = goldUsdValuation(4_000n * 10n ** 18n)
    expect(checkPublicLimit(1_000_000n, 6, valuation)).toBe("within")
    expect(checkPublicLimit(1_000_000_000n, 6, valuation)).toBe("over")
  })
})
