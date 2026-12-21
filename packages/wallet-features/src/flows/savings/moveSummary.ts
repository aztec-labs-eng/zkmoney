import { holdingUsd, type HoldingPrice, type MoveDirection } from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { assetFigure, usdAtomicFloor } from "../../format"
import copy from "../../savings/moveSummary.copy"

/**
 * What the tray and the bell call a move while it sends: its dollar value and where it goes, the
 * shares of a move out or a swap priced at their holding's price. Without a price the line names
 * only the route.
 */
export function moveSummary(
  route: MoveDirection | "vaultSwap",
  amount: bigint,
  price?: HoldingPrice,
): string {
  const to = { in: copy.savings, out: copy.main, vaultSwap: copy.vault }[route]
  const value =
    route === "in" ? amount : price === undefined ? undefined : holdingUsd(amount, price)
  return value === undefined
    ? fmt(copy.unpriced, { to })
    : fmt(copy.priced, { value: usdAtomicFloor(value), to })
}

/**
 * What the tray and the bell call an investing asset's trade while it sends: the dollars a buy
 * spends and the asset they buy, or the units a sale sells and where its dollars land.
 */
export const tradeSummary = (
  direction: MoveDirection,
  amount: bigint,
  asset: { symbol: string; decimals: number },
): string =>
  direction === "in"
    ? fmt(copy.priced, { value: usdAtomicFloor(amount), to: asset.symbol })
    : fmt(copy.priced, {
        value: assetFigure(amount, asset.decimals, asset.symbol),
        to: copy.wallet,
      })
