/** The chain-free half of a PasswordFPC refuel: whether one is owed, and the fee it may declare. */

/** Mirrors the contract's `REFUEL_MAX_FEE`: the ceiling on a refuel's declared fee. */
export const REFUEL_MAX_FEE = 50n * 10n ** 18n

/** What the contract caps a refuel of `amount` at. */
export function refuelFeeCap(amount: bigint): bigint {
  return amount < REFUEL_MAX_FEE ? amount : REFUEL_MAX_FEE
}

export type RefuelAction =
  | { kind: "skip"; balance: bigint }
  | { kind: "refuel"; balance: bigint; resume: boolean }

/**
 * Whether a refuel is owed. A pending claim is always consumed, whatever the balance: the juice
 * behind it is already bridged and only the FPC can claim it.
 */
export function planRefuel(balance: bigint, threshold: bigint, pending: boolean): RefuelAction {
  if (pending) return { kind: "refuel", balance, resume: true }
  if (balance < threshold) return { kind: "refuel", balance, resume: false }
  return { kind: "skip", balance }
}
