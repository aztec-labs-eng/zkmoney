import type { ActivityItem, EngineSavings } from "@obsidion/mobile-engine/protocol"
import type { Figure } from "../amount/amount.ts"

/**
 * Add to Savings and Move to Wallet show on the Savings page once the page can price and run a move
 * (MOB-130's next PR). Until then they stay hidden.
 */
export const SAVINGS_MOVES = false

/** A move between the wallet and Savings, as Activity lists it. */
export type SavingsMove = Extract<ActivityItem, { kind: "savingsMove" }>

// Built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt.
const tenTo = (power: number) => BigInt(`1${"0".repeat(power)}`)

/** `4.5%`: a yearly rate at 18 decimals, as decimal text, to `digits` places, rounded half up. */
export function percent(rate: string, digits: 1 | 2): string {
  const step = tenTo(16 - digits)
  const units = (BigInt(rate) + step / 2n) / step
  const scale = tenTo(digits)
  return `${units / scale}.${String(units % scale).padStart(digits, "0")}%`
}

/** What Savings holds, which can still climb until every vault is read. Absent until then. */
export function savingsFigure(savings: EngineSavings | undefined): Figure | undefined {
  const balance = savings?.balance
  return balance && { ...balance, complete: savings.complete }
}

/** The newest `count` moves between the wallet and Savings, for the Savings page. */
export const savingsMoves = (items: readonly ActivityItem[], count: number): SavingsMove[] =>
  items.filter((item): item is SavingsMove => item.kind === "savingsMove").slice(0, count)
