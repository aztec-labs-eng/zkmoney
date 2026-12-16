import type { EngineInvest, InvestDepositView } from "@obsidion/mobile-engine/protocol"
import { cents, type Figure } from "../amount/amount.ts"

/**
 * What the account's investing assets are worth, floored to the cent, as the web's Invest total.
 * Absent while an asset's units are unread, or while it holds some that are not priced, since
 * they must never count as nothing.
 */
export function investFigure(invest: EngineInvest | undefined): Figure | undefined {
  if (!invest || (!invest.complete && invest.lines.length === 0)) return undefined
  let total = 0n
  for (const { units, value } of invest.lines) {
    if (value) total += cents(value.atomic, value.decimals)
    else if (units === undefined || BigInt(units) !== 0n) return undefined
  }
  return { atomic: String(total), decimals: 2, complete: invest.complete }
}

/**
 * The investing assets Add money lists beside the dollar coins: each the profile still lists, once
 * Invest shows, as Invest's own Deposit does. None while the first deposit registers the account's
 * @tag, which only a dollar coin pays.
 */
export function investDepositOptions(invest: EngineInvest | undefined, registering: boolean) {
  if (registering || !invest?.available) return []
  return invest.lines.filter((line) => !line.delisted)
}

/**
 * What the Invest deposit page shows: the address to copy, then to send to, the deposit on its
 * way, the deposit in Invest, or funds over the most one deposit sends.
 */
export type InvestDepositStage = "copy" | "waiting" | "arriving" | "added" | "limit"

export function investDepositStage(
  copied: boolean,
  view: InvestDepositView | undefined,
): InvestDepositStage {
  if (view?.arrived) return "added"
  if (view?.overLimit) return "limit"
  if (view?.funded) return "arriving"
  return copied ? "waiting" : "copy"
}
