// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { SpotHolding } from "@obsidion/core/oxide"
import type { QueryState } from "@obsidion/front-core/headless"
import { depositUnit, selectAssetUnits } from "../../../src/flows/token/assetUnits"

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"

const held = (id: string, underlying: string) => ({ id, held: { underlying } } as SpotHolding)
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const failed = { status: "failed", error: new Error("down"), refreshing: false } as const

const UNITS = selectAssetUnits(ready([held("eth", WETH), held("wbtc", WBTC)]), {
  eth: { symbol: "ETH" },
})

describe("selectAssetUnits", () => {
  it("counts an asset's token in the profile's symbol, else in the asset's id", () => {
    expect(UNITS).toEqual(
      new Map([
        [WETH.toLowerCase(), "ETH"],
        [WBTC.toLowerCase(), "WBTC"],
      ]),
    )
  })

  it.each([pending, failed])("names none until the assets are read", (assets) => {
    expect(selectAssetUnits(assets, { eth: { symbol: "ETH" } })).toBeUndefined()
  })
})

describe("depositUnit", () => {
  it.each([
    ["the asset's token, whatever its case", { tokenAddress: WETH.toUpperCase() }, "ETH"],
    ["ether the address wraps into it", { tokenAddress: NATIVE, rowToken: WETH }, "ETH"],
    ["a dollar coin", { tokenAddress: DAI }, undefined],
    ["ether no row wraps", { tokenAddress: NATIVE }, undefined],
    ["no token read yet", {}, undefined],
  ])("a deposit funded in %s", (_name, record, unit) => {
    expect(depositUnit(UNITS, record)).toBe(unit)
  })

  it("names no unit while the assets are unread", () => {
    expect(depositUnit(undefined, { tokenAddress: WETH })).toBeUndefined()
  })
})
