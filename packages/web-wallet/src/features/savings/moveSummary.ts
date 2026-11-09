import { savingsValue, type MoveDirection } from "@obsidion/front-core"
import { usdAtomicFloor } from "../../ui/format"

/**
 * What the tray and the bell call a move while it sends: its dollar value and where it goes, the
 * shares of a move out priced at the vault's share price. Without a price the line names only the
 * route.
 */
export function moveSummary(direction: MoveDirection, amount: bigint, sharePrice?: bigint): string {
  const to = direction === "in" ? "Savings" : "Main Account"
  const value =
    direction === "in"
      ? amount
      : sharePrice === undefined
      ? undefined
      : savingsValue(amount, sharePrice)
  return value === undefined ? `Savings to ${to}` : `${usdAtomicFloor(value)} to ${to}`
}
