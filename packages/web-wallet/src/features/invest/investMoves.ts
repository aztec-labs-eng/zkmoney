import type { MoveProduct } from "../moves/moveProduct"
import copy from "./investMoves.copy"

/** Invest buys spot holdings with Main's funds; their price moves with the asset's. */
export const investMoves: MoveProduct = {
  kind: "spot",
  flow: "invest",
  holdings: (s) => ({ registry: s.holdings.spot, values: s.spotValues }),
  copy,
}
