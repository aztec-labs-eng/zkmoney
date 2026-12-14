// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { SpotHolding } from "@obsidion/core/oxide"
import type { ChatItem, QueryState } from "@obsidion/front-core/headless"
import {
  chatUnit,
  depositUnit,
  selectAssetUnits,
  withdrawalUnit,
} from "../../../src/flows/token/assetUnits"

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"

const L2_WETH = `0x${"0D".repeat(32)}`
const L2_WBTC = `0x${"0b".repeat(32)}`

const held = (id: string, underlying: string, l2Token: string) =>
  ({ id, held: { underlying, l2Token } } as SpotHolding)
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const failed = { status: "failed", error: new Error("down"), refreshing: false } as const

const UNITS = selectAssetUnits(ready([held("eth", WETH, L2_WETH), held("wbtc", WBTC, L2_WBTC)]), {
  eth: { symbol: "ETH" },
})

describe("selectAssetUnits", () => {
  it("counts an asset's L1 and L2 tokens in the profile's symbol, else in the asset's id", () => {
    expect(UNITS).toEqual(
      new Map([
        [WETH.toLowerCase(), "ETH"],
        [L2_WETH.toLowerCase(), "ETH"],
        [WBTC.toLowerCase(), "WBTC"],
        [L2_WBTC.toLowerCase(), "WBTC"],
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

  it.each([
    ["wrapped ether", { tokenAddress: WETH, tokenSymbol: "WETH" }, "WETH"],
    ["ether a row wraps", { tokenAddress: NATIVE, rowToken: WETH, tokenSymbol: "ETH" }, "ETH"],
    ["a dollar coin", { tokenAddress: DAI, tokenSymbol: "DAI" }, undefined],
    ["ether no row wraps", { tokenAddress: NATIVE, tokenSymbol: "ETH" }, undefined],
  ])("while the assets are unread, a deposit funded in %s", (_name, record, unit) => {
    expect(depositUnit(undefined, record)).toBe(unit)
  })
})

describe("withdrawalUnit", () => {
  it.each([
    [
      "the asset's token, whatever its case",
      { deployment: { l2Token: L2_WETH.toUpperCase() } },
      "ETH",
    ],
    ["a dollar token", { deployment: { l2Token: `0x${"da".repeat(32)}` } }, undefined],
    ["Main's token, which a record leaves unnamed", {}, undefined],
  ])("a burn of %s", (_name, record, unit) => {
    expect(withdrawalUnit(UNITS, record)).toBe(unit)
  })

  it.each([
    ["an unwrap", { deployment: { l2Token: L2_WETH }, executorUnwrap: {} }, "ETH"],
    ["a dollar token", { deployment: { l2Token: `0x${"da".repeat(32)}` } }, undefined],
  ])("while the assets are unread, a burn of %s", (_name, record, unit) => {
    expect(withdrawalUnit(undefined, record)).toBe(unit)
  })
})

describe("chatUnit", () => {
  const source = (value: unknown) => ({ source: value } as Pick<ChatItem, "source">)

  it.each([
    ["a deposit of the asset", { kind: "deposit", record: { tokenAddress: WETH } }, "ETH"],
    [
      "a withdrawal of the asset",
      { kind: "withdrawal", record: { deployment: { l2Token: L2_WETH } } },
      "ETH",
    ],
    ["a deposit of a dollar token", { kind: "deposit", record: { tokenAddress: DAI } }, undefined],
    ["a payment", { kind: "tx" }, undefined],
  ])("counts %s in its unit", (_name, value, unit) => {
    expect(chatUnit(UNITS, source(value))).toBe(unit)
  })
})
