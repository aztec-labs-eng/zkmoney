import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { QueryState } from "@obsidion/front-core/headless"

export const DONATION_PRESETS = [10n, 50n, 100n] as const
export const DEFAULT_PRESET = 50n

export const dollarsAtomic = (dollars: bigint, decimals: number): bigint =>
  dollars * 10n ** BigInt(decimals)

export function wholeDollars(text: string | null): bigint | undefined {
  if (!text || !/^\d{1,6}$/.test(text)) return undefined
  const dollars = BigInt(text)
  return dollars > 0n ? dollars : undefined
}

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

export function donationDecimals(
  tuple: QueryState<Pick<OxideEnvTuple, "l2TokenImmutables">>,
): number | undefined {
  if (tuple.status === "pending") return undefined
  return (tuple.status === "ready" && tuple.value.l2TokenImmutables?.decimals) || DEFAULT_DECIMALS
}
