import type { ActivityItem, EngineDollars, EngineSavings } from "@obsidion/mobile-engine/protocol"
import { dollars, type Figure } from "../amount/amount.ts"

/**
 * Add to Savings and Move to Wallet show on the Savings page once the page can price and run a move
 * (MOB-130's next PR). Until then they stay hidden.
 */
export const SAVINGS_MOVES = false

/** A move between the wallet and Savings, as Activity lists it. */
export type SavingsMove = Extract<ActivityItem, { kind: "savingsMove" }>

/** What Savings holds, which can still climb until every vault is read. Absent until then. */
export function savingsFigure(savings: EngineSavings | undefined): Figure | undefined {
  const balance = savings?.balance
  return balance && { ...balance, complete: savings.complete }
}

/**
 * What Savings earned, as the web's Savings head shows it: `+` over a gain, `-` under a loss, as
 * when a vault's worth falls below what its shares cost, and no sign at zero. Only a gain shows in
 * the credit color.
 */
export function earnedFigure({ atomic, decimals }: EngineDollars): { text: string; gain: boolean } {
  const value = BigInt(atomic)
  const bare = dollars(String(value < 0n ? -value : value), decimals)
  return { text: value > 0n ? `+${bare}` : value < 0n ? `-${bare}` : bare, gain: value > 0n }
}

/** The newest `count` moves between the wallet and Savings, for the Savings page. */
export const savingsMoves = (items: readonly ActivityItem[], count: number): SavingsMove[] =>
  items.filter((item): item is SavingsMove => item.kind === "savingsMove").slice(0, count)
