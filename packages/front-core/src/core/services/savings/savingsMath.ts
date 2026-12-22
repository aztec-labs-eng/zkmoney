import { RATE_SCALE } from "@obsidion/core/savingsRate"

export const SHARE = 10n ** 18n

export const savingsValue = (shares: bigint, sharePrice: bigint): bigint =>
  (shares * sharePrice) / SHARE

const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000

const yearly = (rate: bigint): number => Number(rate) / Number(RATE_SCALE)

export function savingsVaultSwapGain(net: bigint, from: bigint, to: bigint): bigint | undefined {
  if (to <= from) return undefined
  return (net * (to - from)) / RATE_SCALE
}

export function projectValueAtomic(
  valueAtomic: bigint,
  readAt: number,
  now: number,
  rate: bigint,
): bigint {
  const apy = yearly(rate)
  const ms = now - readAt
  if (valueAtomic <= 0n || ms <= 0 || !(apy > 0)) return valueAtomic
  const growth = Math.expm1((ms / MS_PER_YEAR) * Math.log1p(apy))
  return valueAtomic + (valueAtomic * BigInt(Math.round(growth * 1e18))) / SHARE
}

export interface SavingsProjectionYear {
  year: number
  added: number
  earned: number
  balance: number
}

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
  added: number
  earned: number
  balance: number
}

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
