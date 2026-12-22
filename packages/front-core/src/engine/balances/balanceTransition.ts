import type { BalanceEntry } from "./balances"

export function balanceTransition(
  current: BalanceEntry | undefined,
  next: BalanceEntry,
): BalanceEntry | undefined {
  const older =
    next.anchor !== undefined && current?.anchor !== undefined && next.anchor < current.anchor
  return older ? undefined : next
}
