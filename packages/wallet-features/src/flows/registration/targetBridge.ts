/**
 * The least a bridge-in to the registration's address lands. A bridge lands an exact amount, so its
 * least is the ask itself, never what is left of it.
 */
import { formatUnits } from "viem"
import { swappedFloor } from "@obsidion/front-core/headless"
import type { DepositTarget } from "../../sipa/depositTarget"

/**
 * Whether a bridge-in must not pay the target's address now: something holds the address back, or it
 * already holds the ask.
 */
export function targetHeldBack(target: Pick<DepositTarget, "address" | "ask" | "held">): boolean {
  const { withheld, paused, sending } = target.address
  const { ask, held } = target
  return (
    !!(withheld || paused || sending) || (ask !== undefined && held !== undefined && held >= ask)
  )
}

/**
 * The least a bridge-in to a target's address lands, and the fee its sweep takes, both decimal in
 * the settlement coin's dollars, which every landing coin counts one to one. The least is the whole
 * ask: the sweep floors each coin on its own, and the coin a bridge lands need not be the one the
 * address holds. A landing that swaps into the settlement coin is judged on the least the swap may
 * settle, so it lands at least the floor that swap needs. The amount rounds up to the cent.
 * Undefined until the ask and fee are priced. `decimals` is the settlement coin's.
 */
export function targetBridge(
  target: Pick<DepositTarget, "ask" | "fee" | "floor">,
  decimals: number,
): { amount: string; fee: string } | undefined {
  const { ask, fee, floor } = target
  if (ask === undefined || fee === undefined) return undefined
  const swapped = floor === undefined ? 0n : coinFloor(floor, true, decimals)
  const landed = upToCent(swapped > ask ? swapped : ask, decimals)
  return { amount: formatUnits(landed, decimals), fee: formatUnits(fee, decimals) }
}

/**
 * The least a coin must land at a target's address for its sweep, in the settlement coin's units. A
 * coin the sweep swaps is judged on the least the swap may settle, so it lands the floor that swap
 * needs, rounded up to the cent. `decimals` is the settlement coin's.
 */
export function coinFloor(floor: bigint, swapped: boolean, decimals: number): bigint {
  return swapped ? upToCent(swappedFloor(floor), decimals) : floor
}

const upToCent = (amount: bigint, decimals: number) => {
  const cent = 10n ** BigInt(decimals - 2)
  return ((amount + cent - 1n) / cent) * cent
}
