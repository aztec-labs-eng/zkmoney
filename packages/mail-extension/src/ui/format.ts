/** Rendering of the figures on the digest. Every one comes from a decimal string. */
import { currencyExponent } from "../pay/money"
import type { Money } from "./types"

/**
 * `EUR 3,200.00` — grouped amount behind its currency code.
 *
 * The code leads instead of a symbol because one digest mixes currencies. Digits beyond the
 * currency's precision are shown rather than rounded away: a hidden digit is a changed figure, and
 * every number here is one the user checks against an invoice.
 */
export function formatMoney(amount: string, currency: string): string {
  const trimmed = amount.trim()
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return `${currency} ${trimmed}`
  const [whole = "0", frac = ""] = trimmed.split(".")
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const places = Math.max(currencyExponent(currency), frac.length)
  return places === 0
    ? `${currency} ${grouped}`
    : `${currency} ${grouped}.${frac.padEnd(places, "0")}`
}

export const money = (value: Money): string => formatMoney(value.amount, value.currency)

export const plural = (count: number, noun: string, many = `${noun}s`): string =>
  `${count} ${count === 1 ? noun : many}`

/** `1.5%` — a buffer expressed the way the user reads it, trailing zeros dropped. */
export const percentFromBps = (bps: number): string => `${String(Number((bps / 100).toFixed(2)))}%`

/** `Mar 2026` — coarse on purpose; the month is enough to recognise a payee you have paid. */
export function formatMonth(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric" }).format(new Date(ms))
}

/** Joins class names, dropping the ones switched off. */
export const cx = (...names: (string | false | undefined)[]): string =>
  names.filter(Boolean).join(" ")
