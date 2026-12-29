// A holding's yearly rate, from its vault's share price a window apart. The wallet and the
// marketing site both read it here, so the site advertises the wallet's rate.

/** A rate of `RATE_SCALE` is 100% a year. */
export const RATE_SCALE = 10n ** 18n

/** A 52nd of a 365.25-day year in 12 s blocks: the rate compounds the window's growth 52 times. */
export const RATE_WINDOW_BLOCKS = 50_573n
const WINDOWS_PER_YEAR = 52

/** The yearly rate of a share price that grew from `then` to `now` over one window. */
export function yearlyRate(now: bigint, then: bigint): bigint {
  const growth = (now * RATE_SCALE) / then
  let year = RATE_SCALE
  for (let i = 0; i < WINDOWS_PER_YEAR; i++) year = (year * growth) / RATE_SCALE
  return year - RATE_SCALE
}

/** The highest of `rates`, leaving out the unread ones; none while none is read. */
export const highestRate = (rates: readonly (bigint | undefined)[]): bigint | undefined =>
  rates.reduce<bigint | undefined>(
    (top, rate) => (rate !== undefined && (top === undefined || rate > top) ? rate : top),
    undefined,
  )
