import type { SavingsDirection } from "./types"

/**
 * The one state a Savings move shows from its burn until the credit, in place of the withdrawal
 * copy about Ethereum its burn would otherwise carry.
 */
export const savingsMoveLabel = (
  direction: SavingsDirection,
): "Moving to Savings" | "Moving to Main Account" =>
  direction === "in" ? "Moving to Savings" : "Moving to Main Account"
