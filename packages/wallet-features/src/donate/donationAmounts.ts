/** A donation's amounts in the withdrawal token's base units: its presets, a link's `?amount=` and Other. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { QueryState } from "@obsidion/front-core/headless"

/** The whole dollars a donor picks from, and the one a page opens on when its link names none. */
export const DONATION_PRESETS = [10n, 50n, 100n] as const
export const DEFAULT_PRESET = 50n

export const dollarsAtomic = (dollars: bigint, decimals: number): bigint =>
  dollars * 10n ** BigInt(decimals)

/** The whole dollars `text` names, from 1 to 6 digits; undefined for anything else or zero. */
export function wholeDollars(text: string | null): bigint | undefined {
  if (!text || !/^\d{1,6}$/.test(text)) return undefined
  const dollars = BigInt(text)
  return dollars > 0n ? dollars : undefined
}

/** The most one donation lands: the withdrawal limit less the fee it pays, in whole dollars. */
export function donationMaxAtomic(
  limitAtomic: bigint | undefined,
  feeAtomic: bigint | undefined,
  decimals: number,
): bigint | undefined {
  if (limitAtomic === undefined || feeAtomic === undefined || limitAtomic <= feeAtomic)
    return undefined
  const unit = 10n ** BigInt(decimals)
  return ((limitAtomic - feeAtomic) / unit) * unit
}

/**
 * The withdrawal token's decimals, from the active deployment's published L2 token; undefined
 * while it is read. A deployment that publishes none, or a failed read, has the default token's.
 */
export function donationDecimals(
  tuple: QueryState<Pick<OxideEnvTuple, "l2TokenImmutables">>,
): number | undefined {
  if (tuple.status === "pending") return undefined
  return (tuple.status === "ready" && tuple.value.l2TokenImmutables?.decimals) || DEFAULT_DECIMALS
}
