import { savingsValue, type MoveDirection } from "@obsidion/front-core"
import { fmt } from "../../lib/fmt"
import { usdAtomicFloor } from "../../ui/format"
import copy from "./moveSummary.copy"

/**
 * What the tray and the bell call a move while it sends: its dollar value and where it goes, the
 * shares of a move out priced at the vault's share price. Without a price the line names only the
 * route.
 */
export function moveSummary(direction: MoveDirection, amount: bigint, sharePrice?: bigint): string {
  const to = direction === "in" ? copy.savings : copy.main
  const value =
    direction === "in"
      ? amount
      : sharePrice === undefined
      ? undefined
      : savingsValue(amount, sharePrice)
  return value === undefined
    ? fmt(copy.unpriced, { to })
    : fmt(copy.priced, { value: usdAtomicFloor(value), to })
}
