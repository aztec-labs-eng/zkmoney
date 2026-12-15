import type { EngineInvest } from "@obsidion/mobile-engine/protocol"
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
