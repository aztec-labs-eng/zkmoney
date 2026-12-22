export const RATE_SCALE = 10n ** 18n

export const RATE_WINDOW_BLOCKS = 50_573n
const WINDOWS_PER_YEAR = 52

export function yearlyRate(now: bigint, then: bigint): bigint {
  const growth = (now * RATE_SCALE) / then
  let year = RATE_SCALE
  for (let i = 0; i < WINDOWS_PER_YEAR; i++) year = (year * growth) / RATE_SCALE
  return year - RATE_SCALE
}

export const highestRate = (rates: readonly (bigint | undefined)[]): bigint | undefined =>
  rates.reduce<bigint | undefined>(
    (top, rate) => (rate !== undefined && (top === undefined || rate > top) ? rate : top),
    undefined,
  )
