import { formatUnits } from "viem"
import { withdrawalAmounts, type WithdrawalRecord } from "@obsidion/front-core/headless"
import { assetFigure, usdFigure } from "../../format"

/**
 * The row's and the sheet's figure, in dollars like the balance: the burn, or what it cost where
 * the burn overstates that by money sent back, as a backup passkey add's hold or a registration's
 * return. `cost` is in base units. A burn of an investing asset reads in `unit`, the asset's.
 */
export function withdrawalHeroAmount(
  record: Pick<WithdrawalRecord, "amount" | "rawAmount" | "tokenDecimals">,
  cost?: bigint,
  unit?: string,
): string {
  if (unit) {
    const atomic = cost ?? withdrawalAmounts(record).grossAtomic
    return `-${assetFigure(atomic, record.tokenDecimals, unit)}`
  }
  return `-${usdFigure(
    cost === undefined ? record.amount : formatUnits(cost, record.tokenDecimals),
  )}`
}
