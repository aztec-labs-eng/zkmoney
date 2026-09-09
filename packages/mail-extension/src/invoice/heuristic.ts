/**
 * Last-resort reading of an invoice from the subject and text body.
 *
 * Everything here is a guess, so results are always low confidence and the caller is expected to
 * confirm them with a human. Kept small on purpose: the structured path is where accuracy comes
 * from, and pattern lists like this rot with every new sender template.
 */

export interface HeuristicInput {
  subject: string | null
  /** Raw `From` header; the display name is the best cheap issuer signal in unstructured mail. */
  from: string | null
  body: string | null
}

export interface HeuristicInvoice {
  issuer: string | null
  reference: string | null
  totalAmount: string | null
  currency: string | null
  dueDate: string | null
  warnings: string[]
}

const INVOICE_WORDS = /\b(invoice|rechnung|facture|factura|fattura|faktura|receipt|bill)\b/i

const REFERENCE =
  /\b(?:invoice|rechnung|facture|factura|fattura|inv)\b[\s.:#-]*(?:no|nr|n°|number|#)?[\s.:#-]*([A-Za-z0-9][A-Za-z0-9\/._-]{2,})/i

const CURRENCY_CODES = "EUR|USD|GBP|CHF|JPY|SEK|NOK|DKK|PLN|CZK|CAD|AUD|NZD"

const SYMBOL_CURRENCIES: Record<string, string> = { "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY" }

const NUMBER = "\\d[\\d.,'\\s]*\\d|\\d"

const AMOUNT_BEFORE = new RegExp(`(?:(${CURRENCY_CODES})|([€$£¥]))\\s?(${NUMBER})`, "gi")
const AMOUNT_AFTER = new RegExp(`(${NUMBER})\\s?(?:(${CURRENCY_CODES})|([€$£¥]))`, "gi")

const TOTAL_LINE =
  /\b(total|amount\s+due|balance\s+due|grand\s+total|gesamtbetrag|zu\s+zahlen|montant)\b/i

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

const DATE_PATTERN = [
  "\\d{4}-\\d{2}-\\d{2}",
  "\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}",
  "\\d{1,2}\\.?\\s+[A-Za-z]{3,9}\\.?\\s+\\d{4}",
  "[A-Za-z]{3,9}\\.?\\s+\\d{1,2},?\\s+\\d{4}",
].join("|")

const DUE_DATE = new RegExp(
  `\\b(?:due(?:\\s+(?:on|by|date))?|payable\\s+by|zahlbar\\s+bis|f(?:ä|ae)llig(?:keitsdatum)?(?:\\s+am)?|échéance)\\b\\D{0,16}?(${DATE_PATTERN})`,
  "i",
)

export function extractHeuristic(input: HeuristicInput): HeuristicInvoice | null {
  const subject = input.subject ?? ""
  const body = input.body ?? ""
  if (!INVOICE_WORDS.test(subject) && !INVOICE_WORDS.test(body)) return null

  const warnings: string[] = []
  const amount = findAmount(subject, body)
  const reference = findReference(subject) ?? findReference(body)
  if (!amount && !reference) return null

  return {
    issuer: findIssuer(input.from),
    reference,
    totalAmount: amount?.value ?? null,
    currency: amount?.currency ?? null,
    dueDate: findDueDate(`${subject}\n${body}`, warnings),
    warnings: [...warnings, "fields inferred from free text"],
  }
}

function findReference(text: string): string | null {
  const match = REFERENCE.exec(text)
  const candidate = match?.[1]?.replace(/[.,;:]+$/, "")
  // A reference without a digit is almost always the next English word, not an invoice number.
  return candidate && /\d/.test(candidate) ? candidate : null
}

interface AmountMatch {
  value: string
  currency: string | null
  numeric: number
}

/** Subject wins, then a line that calls itself a total, then the largest amount in the body. */
function findAmount(subject: string, body: string): AmountMatch | null {
  const fromSubject = amountsIn(subject)[0]
  if (fromSubject) return fromSubject

  const totalLine = body
    .split(/\r?\n/)
    .find((line) => TOTAL_LINE.test(line) && amountsIn(line).length > 0)
  if (totalLine) return amountsIn(totalLine)[0] ?? null

  return amountsIn(body).sort((a, b) => b.numeric - a.numeric)[0] ?? null
}

function amountsIn(text: string): AmountMatch[] {
  const found: AmountMatch[] = []
  for (const [pattern, order] of [
    [AMOUNT_BEFORE, "before"],
    [AMOUNT_AFTER, "after"],
  ] as const) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const raw = order === "before" ? match[3] : match[1]
      const code = order === "before" ? match[1] : match[2]
      const symbol = order === "before" ? match[2] : match[3]
      const value = normalizeLooseAmount(raw ?? "")
      if (!value) continue
      const currency = code?.toUpperCase() ?? (symbol ? SYMBOL_CURRENCIES[symbol] ?? null : null)
      found.push({ value, currency, numeric: Number(value) })
    }
  }
  return found
}

/**
 * `1.234,56`, `1,234.56`, `1'234.56` and `49,90` all reach the same decimal string: the last
 * separator is the decimal point unless it groups exactly three digits.
 */
export function normalizeLooseAmount(raw: string): string | null {
  const compact = raw.replace(/[\s']/g, "")
  if (!/^\d[\d.,]*$/.test(compact)) return null
  const lastSeparator = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."))
  if (lastSeparator < 0) return compact
  const fraction = compact.slice(lastSeparator + 1)
  const integer = compact.slice(0, lastSeparator).replace(/[.,]/g, "")
  if (!/^\d+$/.test(fraction) || !/^\d+$/.test(integer)) return null
  if (fraction.length === 3) return integer + fraction
  return `${integer}.${fraction}`
}

function findDueDate(text: string, warnings: string[]): string | null {
  const match = DUE_DATE.exec(text)
  return match?.[1] ? normalizeLooseDate(match[1], warnings) : null
}

export function normalizeLooseDate(raw: string, warnings: string[]): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (iso) return raw

  const numeric = /^(\d{1,2})([./])(\d{1,2})\2(\d{2,4})$/.exec(raw)
  if (numeric) {
    const first = Number(numeric[1])
    const second = Number(numeric[3])
    // `12/03/2026` is March in Europe and December in the US. Dots are day-first; slashes are read
    // month-first and flagged, since only an out-of-range day settles them.
    const dayFirst = numeric[2] === "." || first > 12
    if (!dayFirst && second <= 12) warnings.push(`ambiguous date order in ${raw}`)
    return isoDate(fullYear(numeric[4] ?? ""), dayFirst ? second : first, dayFirst ? first : second)
  }

  const dayMonth = /^(\d{1,2})\.?\s+([A-Za-z]{3,9})\.?\s+(\d{4})$/.exec(raw)
  if (dayMonth)
    return isoDate(Number(dayMonth[3]), monthNumber(dayMonth[2] ?? ""), Number(dayMonth[1]))

  const monthDay = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(raw)
  if (monthDay)
    return isoDate(Number(monthDay[3]), monthNumber(monthDay[1] ?? ""), Number(monthDay[2]))

  return null
}

function monthNumber(name: string): number {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1
}

function fullYear(raw: string): number {
  const year = Number(raw)
  return raw.length === 2 ? 2000 + year : year
}

function isoDate(year: number, month: number, day: number): string | null {
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(
    2,
    "0",
  )}`
}

function findIssuer(from: string | null): string | null {
  if (!from) return null
  const display = /^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1]?.trim()
  if (display) return display
  return /@([^\s>]+)/.exec(from)?.[1] ?? null
}
