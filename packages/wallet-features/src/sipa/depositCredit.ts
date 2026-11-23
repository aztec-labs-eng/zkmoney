import type { DepositTokenOption } from "@obsidion/front-core/headless"
import copy from "./depositCredit.copy"

/**
 * What a deposit of `token` credits. A row's own token credits its L2 asset one to one, less the row fee; a token the
 * SIPA swaps credits `settlement`, its row's token, at the market rate.
 */
export function depositCreditNote(
  token: DepositTokenOption,
  settlement: DepositTokenOption,
): string {
  return token.swapped ? copy.swapped(token.symbol, settlement.symbol) : copy.direct(token.symbol)
}
