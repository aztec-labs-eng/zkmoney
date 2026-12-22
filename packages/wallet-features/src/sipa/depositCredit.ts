import type { DepositTokenOption } from "@obsidion/front-core/headless"
import copy from "./depositCredit.copy"

export function depositCreditNote(
  token: DepositTokenOption,
  settlement: DepositTokenOption,
): string {
  return token.swapped ? copy.swapped(token.symbol, settlement.symbol) : copy.direct(token.symbol)
}
