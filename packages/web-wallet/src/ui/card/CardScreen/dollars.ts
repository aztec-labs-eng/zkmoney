import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"

/** Dollars from a base-unit decimal string, as the Card System sends amounts. */
export const dollars = (atomic: string) => usdAtomicFloor(BigInt(atomic), DEFAULT_DECIMALS)
