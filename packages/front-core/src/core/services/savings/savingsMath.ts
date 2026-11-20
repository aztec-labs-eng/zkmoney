// The calculator's arithmetic, after Harry's earnMath (#2198). `rate` is a holding's yearly rate
// at `RATE_SCALE`.
import { RATE_SCALE } from "../holdings/holdingFigures"

/** One sUSDS share, 18 decimals; a share price is the assets this many shares redeem for. */
export const SHARE = 10n ** 18n

/** What `shares` redeem for at `sharePrice`, the vault's assets per `SHARE`. */
export const savingsValue = (shares: bigint, sharePrice: bigint): bigint =>
  (shares * sharePrice) / SHARE

const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000

/** The rate as a yearly fraction, for the float math of a projection. */
const yearly = (rate: bigint): number => Number(rate) / Number(RATE_SCALE)

/**
 * What moving `net` from a vault at rate `from` into one at `to` earns more a year. Undefined when
 * `to` earns no more.
 */
export function savingsVaultSwapGain(net: bigint, from: bigint, to: bigint): bigint | undefined {
  if (to <= from) return undefined
  return (net * (to - from)) / RATE_SCALE
}

/**
 * `valueAtomic` carried from `readAt` to `now` at `rate`: the between-reads estimate behind the
 * ticking figure. A rate at or below zero projects nothing. (Harry's, #2198.)
 */
export function projectValueAtomic(
  valueAtomic: bigint,
  readAt: number,
  now: number,
  rate: bigint,
): bigint {
  const apy = yearly(rate)
  const ms = now - readAt
  if (valueAtomic <= 0n || ms <= 0 || !(apy > 0)) return valueAtomic
  // Growth over a short interval is a tiny fraction; expm1/log1p keep it where pow would round it.
  const growth = Math.expm1((ms / MS_PER_YEAR) * Math.log1p(apy))
  return valueAtomic + (valueAtomic * BigInt(Math.round(growth * 1e18))) / SHARE
}

/**
 * The years `amount` takes at `rate`, compounding, to earn back `fee`: what a move in costs against
 * what it earns. Undefined when it never does: no amount, or a rate at or below zero. Zero for no
 * fee.
 */
export function savingsFeePaybackYears(
  amount: bigint,
  fee: bigint,
  rate: bigint,
): number | undefined {
  if (fee <= 0n) return 0
  const apy = yearly(rate)
  if (amount <= 0n || !(apy > 0)) return undefined
  return Math.log1p(Number(fee) / Number(amount)) / Math.log1p(apy)
}

/** A move in whose fee its first year's earnings would not cover gets a heads-up. */
export const SAVINGS_FEE_PAYBACK_NOTICE_YEARS = 1

/**
 * The years a move in takes to earn back its fee, when that is past
 * `SAVINGS_FEE_PAYBACK_NOTICE_YEARS`: the case the move sheet warns of. Undefined when it pays
 * back sooner, and when it never can, since a rate unread or at zero says nothing about the vault.
 */
export function savingsFeePaybackNotice(
  amount: bigint,
  fee: bigint,
  rate: bigint,
): number | undefined {
  const years = savingsFeePaybackYears(amount, fee, rate)
  return years !== undefined && years > SAVINGS_FEE_PAYBACK_NOTICE_YEARS ? years : undefined
}

export interface SavingsProjectionYear {
  year: number
  /** The start amount plus every top-up so far. */
  added: number
  earned: number
  balance: number
}

/** A start amount plus a monthly top-up, compounding at `rate`, at the end of each year. */
export function projectSavings(
  start: number,
  monthly: number,
  years: number,
  rate: bigint,
): SavingsProjectionYear[] {
  return projectSavingsMonthly(start, monthly, Math.round(years * 12), rate)
    .filter((row) => row.month % 12 === 0)
    .map(({ month, ...rest }) => ({ year: month / 12, ...rest }))
}

export interface SavingsProjectionMonth {
  month: number
  /** The start amount plus every top-up so far. */
  added: number
  earned: number
  balance: number
}

/** The same projection one month at a time: `rate` compounded to a twelfth, then the top-up. */
export function projectSavingsMonthly(
  start: number,
  monthly: number,
  months: number,
  rate: bigint,
): SavingsProjectionMonth[] {
  const monthRate = Math.expm1(Math.log1p(yearly(rate)) / 12)
  const rows: SavingsProjectionMonth[] = []
  let balance = start
  let added = start
  for (let month = 1; month <= months; month++) {
    balance = balance * (1 + monthRate) + monthly
    added += monthly
    rows.push({ month, added, earned: balance - added, balance })
  }
  return rows
}
