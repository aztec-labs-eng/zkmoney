import { holdingUsd, type HoldingPrice, type MoveDirection } from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { usdAtomicFloor } from "../../format"
import copy from "../../savings/moveSummary.copy"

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
