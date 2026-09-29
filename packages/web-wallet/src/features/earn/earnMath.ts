/** Earn's savings rate: one figure for the pill, the calculator and the sheet projections. */
export const EARN_APY = 0.055
export const APY_LABEL = `${(EARN_APY * 100).toFixed(1)}% APY`

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000

/** A balance after `ms` of continuous compounding at the APY. */
export function grow(balance: number, ms: number): number {
  if (balance <= 0 || ms <= 0) return balance
  return balance * Math.pow(1 + EARN_APY, ms / MS_PER_YEAR)
}

/** A lump sum after `years`, compounding monthly. */
export function projectLumpSum(amount: number, years: number): number {
  return amount * Math.pow(1 + EARN_APY / 12, 12 * years)
}

export type ProjectionPoint = { months: number; contributions: number; total: number }

/**
 * Month-by-month growth of a starting amount plus a monthly contribution, compounding monthly.
 * Returns one point per month, months 1..N.
 */
export function projectSeries(start: number, monthly: number, years: number): ProjectionPoint[] {
  const rate = EARN_APY / 12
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

/** What a balance pays per day, month and year at the APY, before compounding. */
export function simpleEarnings(amount: number): { day: number; month: number; year: number } {
  const year = amount * EARN_APY
  return { day: year / 365, month: year / 12, year }
}

/** Days until a balance has earned its first `target` dollars; Infinity for nothing invested. */
export function daysToEarn(amount: number, target = 1): number {
  const perDay = simpleEarnings(amount).day
  return perDay > 0 ? Math.ceil(target / perDay) : Infinity
}

/** `$3.3k` / `$10k` / `$850` axis labels. */
export function usdKilo(n: number): string {
  if (n >= 1000) {
    const k = n / 1000
    return `$${(Number.isInteger(k) ? k : k.toFixed(1)).toString().replace(/\.0$/, "")}k`
  }
  return `$${Math.round(n)}`
}

/** `$1,000` / `$1,000.02` — grouped dollars, cents only when present. */
export function usdCompact(n: number): string {
  const rounded = Math.round(n * 100) / 100
  const cents = Math.abs(rounded % 1) > 0
  return `$${rounded.toLocaleString("en-US", {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: 2,
  })}`
}

/** Dollars split into the two-decimal figure and the four digits that tick beneath it. */
export function splitTicking(n: number): { whole: string; ticking: string } {
  const micro = Math.max(Math.round(n * 1_000_000), 0)
  const cents = Math.floor(micro / 10_000) / 100
  return {
    whole: `$${cents.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`,
    ticking: String(micro % 10_000).padStart(4, "0"),
  }
}
