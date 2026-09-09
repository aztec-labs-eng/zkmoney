/** Selection arithmetic and the rules that decide whether a batch may run. */
import type { InvoiceRow } from "./types"

/** Scales a decimal string to an integer count of `places` decimals. */
function toScaled(value: string, places: number): bigint {
  const negative = value.trim().startsWith("-")
  const [whole = "0", frac = ""] = value.trim().replace(/^[-+]/, "").split(".")
  const digits = `${whole}${frac.padEnd(places, "0").slice(0, places)}`
  return BigInt(negative ? `-${digits}` : digits)
}

function fromScaled(scaled: bigint, places: number): string {
  if (places === 0) return scaled.toString()
  const sign = scaled < 0n ? "-" : ""
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(places + 1, "0")
  return `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}`
}

/**
 * Adds decimal strings exactly, through BigInt minor units.
 *
 * A batch total is the number the user weighs the whole run against, so it cannot inherit float
 * drift from summing amounts as numbers.
 */
export function sumDecimals(values: readonly string[]): string {
  if (values.length === 0) return "0"
  const places = values.reduce((max, v) => Math.max(max, (v.split(".")[1] ?? "").length), 0)
  const total = values.reduce((acc, v) => acc + toScaled(v, places), 0n)
  return fromScaled(total, places)
}

export type CurrencyTotal = { currency: string; amount: string; count: number }

/** Totals per currency, in first-seen order. Across currencies a single figure would be a lie. */
export function totalsByCurrency(rows: readonly InvoiceRow[]): CurrencyTotal[] {
  const order: string[] = []
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const bucket = groups.get(row.currency)
    if (bucket) bucket.push(row.amount)
    else {
      order.push(row.currency)
      groups.set(row.currency, [row.amount])
    }
  }
  return order.map((currency) => {
    const amounts = groups.get(currency) ?? []
    return { currency, amount: sumDecimals(amounts), count: amounts.length }
  })
}

export const isFirstTime = (row: InvoiceRow): boolean => row.history.kind === "first-time"

/** Splits the list into the two groups the screen keeps visually apart. */
export function partitionByHistory(rows: readonly InvoiceRow[]): {
  known: InvoiceRow[]
  firstTime: InvoiceRow[]
} {
  return {
    known: rows.filter((row) => !isFirstTime(row)),
    firstTime: rows.filter(isFirstTime),
  }
}

/**
 * Rows safe to reach with one click: paid before, and signed by the payee's own domain.
 *
 * Anything a fraudster can manufacture — a new payee, an unaligned or missing signature — is left
 * for the user to pick deliberately.
 */
export function safeToSelectAll(rows: readonly InvoiceRow[]): InvoiceRow[] {
  return rows.filter((row) => !isFirstTime(row) && row.verification.status === "aligned")
}

/** Selected first-time payees still lacking their own confirmation. */
export function unconfirmedFirstTime(
  rows: readonly InvoiceRow[],
  selectedIds: ReadonlySet<string>,
  confirmedIds: ReadonlySet<string>,
): InvoiceRow[] {
  return rows.filter(
    (row) => isFirstTime(row) && selectedIds.has(row.id) && !confirmedIds.has(row.id),
  )
}

export const selectedRows = (
  rows: readonly InvoiceRow[],
  selectedIds: ReadonlySet<string>,
): InvoiceRow[] => rows.filter((row) => selectedIds.has(row.id))
