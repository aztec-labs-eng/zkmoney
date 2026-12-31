import type { Money } from "@obsidion/front-core/headless"
import copy from "./activityRow.copy"
import { usdCents } from "./money"

/** A request's figure: signed dollars, or "Any amount" for a link with none. */
export function requestAmountText(
  money: Money,
  sign: "+" | "-" | "",
  anyWhenZero: boolean,
): string {
  return anyWhenZero && money.atomic === 0n ? copy.amount.any : `${sign}${usdCents(money)}`
}
