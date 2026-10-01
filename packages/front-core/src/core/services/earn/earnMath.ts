// Pure Earn arithmetic. The number functions drive the calculator, preview and sheet copy from an
// `apy` the caller reads off the port; the bigint functions carry base-unit amounts (18 decimals)
// without leaving integers. Nothing here reads a rate on its own.

const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000
const DAYS_PER_YEAR = 365
/** Sky quotes its per-second rate against a 365-day year; matching it keeps the shown APY Sky's. */
const SECONDS_PER_YEAR = 365 * 24 * 60 * 60
const RAY = 10n ** 27n
const WAD = 10n ** 18n

/** Yearly fraction from Sky's per-second savings rate (RAY, 1e27): 0.055 for 5.5%. */
export function apyFromSsr(ssrRay: bigint): number {
  // The rate above 1 is tiny; subtract in bigint so the double keeps every digit of it.
  const perSecond = Number(ssrRay - RAY) / 1e27
  return Math.expm1(SECONDS_PER_YEAR * Math.log1p(perSecond))
}

/** Sky's per-second rate (RAY) for a yearly fraction; the inverse of `apyFromSsr`. */
export function ssrFromApy(apy: number): bigint {
  const perSecond = Math.expm1(Math.log1p(apy) / SECONDS_PER_YEAR)
  return RAY + BigInt(Math.round(perSecond * 1e27))
}

/** A balance after `ms` of continuous compounding at `apy`. */
export function grow(balance: number, ms: number, apy: number): number {
  if (balance <= 0 || ms <= 0) return balance
  return balance * Math.pow(1 + apy, ms / MS_PER_YEAR)
}

/** A lump sum after `years` at the effective annual yield. */
export function projectLumpSum(amount: number, years: number, apy: number): number {
  return amount * Math.pow(1 + apy, years)
}

export type ProjectionPoint = { months: number; contributions: number; total: number }

/**
 * Month-by-month growth of a starting amount plus a monthly contribution, compounding monthly.
 * Returns one point per month, months 1..N.
 */
export function projectSeries(
  start: number,
  monthly: number,
  years: number,
  apy: number,
): ProjectionPoint[] {
  const rate = Math.expm1(Math.log1p(apy) / 12)
  const points: ProjectionPoint[] = []
  let total = start
  let contributions = start
  for (let month = 1; month <= Math.round(years * 12); month++) {
    total = total * (1 + rate) + monthly
    contributions += monthly
    points.push({ months: month, contributions, total })
  }
  return points
}

/** What a balance pays per day, month and year at `apy`, before compounding. */
export function simpleEarnings(
  amount: number,
  apy: number,
): { day: number; month: number; year: number } {
  const year = amount * apy
  return { day: year / DAYS_PER_YEAR, month: year / 12, year }
}

/** Days until a balance has earned its first `target` dollars; Infinity for nothing invested. */
export function daysToEarn(amount: number, apy: number, target = 1): number {
  const perDay = simpleEarnings(amount, apy).day
  return perDay > 0 ? Math.ceil(target / perDay) : Infinity
}

/**
 * `valueAtomic` carried from `readAt` to `now` at `apy`: the between-reads estimate behind the
 * ticking figure. A rate at or below zero, or an unknown one, projects nothing.
 */
export function projectValueAtomic(
  valueAtomic: bigint,
  readAt: number,
  now: number,
  apy: number,
): bigint {
  const ms = now - readAt
  if (valueAtomic <= 0n || ms <= 0 || !(apy > 0)) return valueAtomic
  // Growth over a short interval is a tiny fraction; expm1/log1p keep it where pow would round it.
  const growth = Math.expm1((ms / MS_PER_YEAR) * Math.log1p(apy))
  return valueAtomic + (valueAtomic * BigInt(Math.round(growth * 1e18))) / WAD
}

/** DAI base units for `sharesAtomic` at `sharePriceAtomic` (DAI per 1e18 shares), floored. */
export function sharesToDai(sharesAtomic: bigint, sharePriceAtomic: bigint): bigint {
  return (sharesAtomic * sharePriceAtomic) / WAD
}

/** Shares `daiAtomic` buys at `sharePriceAtomic`, floored. A share price is never zero on chain. */
export function daiToShares(daiAtomic: bigint, sharePriceAtomic: bigint): bigint {
  if (sharePriceAtomic <= 0n) throw new Error("Earn share price must be positive")
  return (daiAtomic * WAD) / sharePriceAtomic
}
