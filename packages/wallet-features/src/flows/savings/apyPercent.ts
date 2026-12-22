import { RATE_SCALE } from "@obsidion/core/savingsRate"

const TENTH_PERCENT = RATE_SCALE / 1000n

export function apyPercent(rate: bigint): string {
  const tenths = (rate + TENTH_PERCENT / 2n) / TENTH_PERCENT
  return `${tenths / 10n}.${tenths % 10n}%`
}
