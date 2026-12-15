// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { QueryState } from "@obsidion/front-core/headless"
import { selectAssetLimits } from "../../../src/flows/limits/assetLimits"

const E18 = 10n ** 18n
const ASSETS = [
  { id: "eth", decimals: 18, txAmountCap: 3n * E18 },
  { id: "wbtc", decimals: 8, txAmountCap: 25_000_000n },
  { id: "unlisted", decimals: 18, txAmountCap: E18 },
]
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })

describe("selectAssetLimits", () => {
  it("states each listed asset's portal cap in the asset's units, in the profile's order", () => {
    const limits = selectAssetLimits(ready(ASSETS), ["wbtc", "eth", "absent"], {
      eth: { symbol: "ETH" },
    })

    const figures = [
      ["0.25", "WBTC"],
      ["3", "ETH"],
    ].map((figure) => figure.join(" "))
    expect(limits.map(({ symbol }) => symbol)).toEqual(["WBTC", "ETH"])
    // One cap bounds a deposit and a withdrawal.
    expect(limits.map(({ deposit }) => deposit)).toEqual(figures)
    expect(limits.map(({ withdrawal }) => withdrawal)).toEqual(figures)
  })

  it.each([
    ["unread", { status: "pending", refreshing: true } as const],
    ["failed", { status: "failed", error: new Error("down"), refreshing: false } as const],
  ])("states none while the assets are %s", (_name, assets) => {
    expect(selectAssetLimits(assets, ["eth"], {})).toEqual([])
  })
})
