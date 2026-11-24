/** A donation's amounts in the withdrawal token's base units: its presets, a link's `?amount=` and Other. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { QueryState } from "@obsidion/front-core/headless"

/** The whole dollars a donor picks from. */
export const DONATION_PRESETS = [10n, 50n, 100n] as const

/** The preset a page opens on when its link names no amount. */
export const DEFAULT_PRESET = 50n

export const dollarsAtomic = (dollars: bigint, decimals: number): bigint =>
  dollars * 10n ** BigInt(decimals)

/** The whole dollars `atomic` holds, the cents dropped. */
export const atomicDollars = (atomic: bigint, decimals: number): bigint =>
  atomic / 10n ** BigInt(decimals)

/** The whole dollars `text` names, from 1 to 6 digits; undefined for anything else or zero. */
export function wholeDollars(text: string | null): bigint | undefined {
  if (!text || !/^\d{1,6}$/.test(text)) return undefined
  const dollars = BigInt(text)
  return dollars > 0n ? dollars : undefined
}

/** Other's text as its field keeps it: digits only, at most six. */
export const otherText = (typed: string): string => typed.replace(/[^\d]/g, "").slice(0, 6)

/** Other's whole dollars in base units; undefined while it holds none. */
export function otherAtomic(text: string, decimals: number): bigint | undefined {
  const dollars = wholeDollars(text)
  return dollars === undefined ? undefined : dollarsAtomic(dollars, decimals)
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
 * while the deployment is read. A deployment that publishes none, or a failed read, has the
 * default token's.
 */
export function donationDecimals(
  tuple: QueryState<Pick<OxideEnvTuple, "l2TokenImmutables">>,
): number | undefined {
  if (tuple.status === "pending") return undefined
  return (tuple.status === "ready" && tuple.value.l2TokenImmutables?.decimals) || DEFAULT_DECIMALS
}
