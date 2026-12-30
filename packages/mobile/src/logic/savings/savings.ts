import type { ActivityItem, EngineDollars, EngineSavings } from "@obsidion/mobile-engine/protocol"
import { dollars, type Figure } from "../amount/amount.ts"

/** A move between the wallet and Savings, as Activity lists it. */
export type SavingsMove = Extract<ActivityItem, { kind: "savingsMove" }>

/**
 * Whether Savings' figures are final: the boot sync ended, and this session read every vault's
 * shares and the account's moves back from the chain.
 */
export const savingsRead = (savings: EngineSavings | undefined): boolean =>
  !!savings?.complete && !savings.rebuilding

/**
 * What Savings holds, which can still change until `savingsRead`. Absent until every vault's shares
 * and price are known, and while $0 may only mean that a move is still to be read.
 */
export function savingsFigure(savings: EngineSavings | undefined): Figure | undefined {
  const balance = savings?.balance
  return balance && { ...balance, complete: savingsRead(savings) }
}

/**
 * Whether a move between the wallet and Savings can be priced: Savings lists a vault, the boot sync
 * ended, and this session read every vault's shares and a price.
 */
export const savingsMovable = (savings: EngineSavings | undefined): boolean =>
  !!savings?.complete && savings.lines.length > 0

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
