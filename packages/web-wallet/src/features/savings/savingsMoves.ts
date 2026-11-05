import type { MoveProduct } from "../moves/moveProduct"
import copy from "./savingsMoves.copy"

/** Savings moves Main's funds into yield holdings, which earn a rate. */
export const savingsMoves: MoveProduct = {
  kind: "yield",
  flow: "savings",
  holdings: (s) => ({ registry: s.holdings.yield, values: s.yieldValues }),
  copy,
}
