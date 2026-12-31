import type { ActivityItem, EngineDollars, EngineSavings } from "@obsidion/mobile-engine/protocol"
import { dollars, type Figure } from "../amount/amount.ts"

/** A move between the wallet and Savings, as Activity lists it. */
export type SavingsMove = Extract<ActivityItem, { kind: "savingsMove" }>

/**
 * What Savings holds, which can still change until the boot sync ends and this session reads every
 * vault's shares. Absent until every vault's shares and price are known.
 */
export function savingsFigure(savings: EngineSavings | undefined): Figure | undefined {
  const balance = savings?.balance
  return balance && { ...balance, complete: savings.complete }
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
export const savingsMoves = <T extends ActivityItem>(items: readonly T[], count: number) =>
  items.filter((item): item is T & SavingsMove => item.kind === "savingsMove").slice(0, count)
