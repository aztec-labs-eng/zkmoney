/**
 * What a bridge-in to the registration's address lands. A bridge lands an exact amount, so it sizes
 * to the ask itself, never to what is left of it.
 */
import { formatUnits } from "viem"
import type { DepositTarget } from "../../sipa/depositTarget"

/**
 * What a bridge-in to a target's address lands, decimal in a coin of `decimals.coin`, and the fee
 * its sweep takes, decimal in the settlement coin. It lands the whole ask, rounded up so it never
 * lands short: the sweep floors each coin on its own, and the coin a bridge lands need not be the one
 * the address holds. Undefined until the ask and fee are priced, and once the address holds the ask.
 */
export function targetBridge(
  target: Pick<DepositTarget, "ask" | "fee" | "held">,
  decimals: { coin: number; settlement: number },
): { amount: string; fee: string } | undefined {
  const { ask, fee, held } = target
  if (ask === undefined || fee === undefined) return undefined
  if (held !== undefined && held >= ask) return undefined
  const unit = 10n ** BigInt(decimals.settlement)
  const landed = (ask * 10n ** BigInt(decimals.coin) + unit - 1n) / unit
  return {
    amount: formatUnits(landed, decimals.coin),
    fee: formatUnits(fee, decimals.settlement),
  }
}
