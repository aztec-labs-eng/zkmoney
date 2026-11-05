/** How a Savings line and a move read a holding's value: Main's in dollars, a spot base's in its unit. */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import type { HoldingFigure, HoldingValue } from "@obsidion/front-core/holdings"
import type { MoveRecord } from "@obsidion/front-core/moves"
import { HoldingLines } from "../../../src/features/savings/HoldingLines/HoldingLines"
import { moveUsd } from "../../../src/features/savings/moveView"
import { tokenAtomic, usdAtomicFloor } from "../../../src/ui/format"

const WAD = 10n ** 18n
const ETH: HoldingFigure = {
  sharePrice: WAD,
  shareDecimals: 18,
  asset: { symbol: "WETH", decimals: 18 },
  base: { symbol: "WETH", decimals: 18 },
  usdPerAsset: 2_000n * WAD,
  readAt: 1,
}
const DAI: HoldingFigure = {
  ...ETH,
  asset: { symbol: "DAI", decimals: 18 },
  base: { symbol: "DAI", decimals: 18 },
  usdPerAsset: WAD,
}
const onEth: HoldingValue = {
  featureId: "fea-vault-eth",
  name: "Staked ETH",
  exitOnly: false,
  baseHolding: "fea-token-weth",
  symbol: "ETH",
  figure: ETH,
  shares: WAD / 50n,
  assets: WAD / 50n,
  usd: 40n * WAD,
}
const onMain: HoldingValue = {
  featureId: "fea-vault-sky",
  name: "Sky Savings Rate",
  exitOnly: false,
  symbol: "DAI",
  figure: DAI,
  assets: 12n * WAD,
  usd: 12n * WAD,
}

const move = (direction: "in" | "out", amount: bigint, over: Partial<MoveRecord> = {}) =>
  ({ id: "m", featureId: "f", direction, amount, ...over } as MoveRecord)

describe("moveUsd", () => {
  it("prices what leaves a spot base at the base's feed", () => {
    expect(moveUsd(move("in", WAD / 2n), onEth)).toBe(1_000n * WAD)
    const claimed = move("out", WAD, { deposit: { amount: WAD } as MoveRecord["deposit"] })
    expect(moveUsd(claimed, onEth)).toBe(2_000n * WAD)
  })

  it("counts what leaves Main in dollars, before any figure is read", () => {
    expect(moveUsd(move("in", 5n * WAD), undefined)).toBe(5n * WAD)
  })

  it("leaves a spot base's move unpriced until its figure is read", () => {
    const unread: HoldingValue = { featureId: onEth.featureId, exitOnly: false, baseHolding: "w" }
    expect(moveUsd(move("in", WAD), unread)).toBeUndefined()
  })
})

describe("HoldingLines", () => {
  let container: HTMLElement | undefined
  afterEach(() => container?.remove())

  it("shows a holding on a spot base in the base's unit with its dollars, and Main's in dollars", () => {
    container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    act(() => root.render(<HoldingLines lines={[onEth, onMain]} />))
    const rows = [...container.querySelectorAll("li")].map((li) => li.textContent)
    expect(rows).toEqual([
      `${onEth.name}${tokenAtomic(onEth.assets!, 18, onEth.symbol!)}${usdAtomicFloor(onEth.usd!)}`,
      `${onMain.name}${usdAtomicFloor(onMain.usd!)}`,
    ])
    act(() => root.unmount())
  })
})
