import type { CandidateType, InvoiceCandidate, InvoiceLine, PdfToken } from "@obsidion/core/types"
import { unionBoxes } from "./layout.js"

const MONEY =
  /(?<![A-Za-z0-9_])(?<!\d[.,/])(?:\([ \t]*)?(?:[+\-−][ \t]*)?(?:(?:US\$|CA\$|AU\$|NZ\$|HK\$|SG\$|GBP|USD|EUR|CAD|AUD|NZD|CHF|JPY|CNY|INR|SEK|NOK|DKK|PLN|ZAR|SGD|HKD|AED|SAR|[£€$¥])[ \t]*)?(?:\d{1,3}(?:[, \u00a0\u202f]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[ \t]*(?:GBP|USD|EUR|CAD|AUD|CHF|JPY|CNY|INR|[£€$¥]))?(?:[ \t]*\))?(?![A-Za-z0-9_]|[.,/]\d)/g
const CURRENCIES =
  /US\$|CA\$|AU\$|NZ\$|HK\$|SG\$|[£€$¥]|\b(?:GBP|USD|EUR|CAD|AUD|NZD|CHF|JPY|CNY|SEK|NOK|DKK|PLN|CZK|HUF|INR|ZAR|SGD|HKD|AED|SAR|BRL|MXN|ILS|TRY|RON|BGN|KRW|THB|TWD)\b/g
const CURRENCY: Record<string, string> = {
  "£": "GBP",
  "€": "EUR",
  "US$": "USD",
  "CA$": "CAD",
  "AU$": "AUD",
  "NZ$": "NZD",
  "HK$": "HKD",
  "SG$": "SGD",
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const MONTH_PATTERN =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
const DATES = new RegExp(
  "\\b(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/.−-]\\d{1,2}[/.−-]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?[ \\t]+" +
    MONTH_PATTERN +
    "[,.]?[ \\t]+\\d{4}|" +
    MONTH_PATTERN +
    "[ \\t]+\\d{1,2}(?:st|nd|rd|th)?[,]?[ \\t]+\\d{4})\\b",
  "gi",
)
// Length is syntax, never checksum acceptance. Unknown countries retain every plausible boundary.
const IBAN_LENGTH: Record<string, number> = {
  GB: 22,
  DE: 22,
  FR: 27,
  NL: 18,
  IE: 22,
  ES: 24,
  IT: 27,
  BE: 16,
  AT: 20,
  CH: 21,
  PL: 28,
  PT: 25,
  DK: 18,
  NO: 15,
  SE: 24,
  FI: 18,
  LU: 20,
}

/** Exact string arithmetic, including negatives. Never passes through Number. */
export function normalizeMoney(raw: string): string {
  const negative = /[-−(]/.test(raw)
  const digits = raw.replace(/[^\d.]/g, "")
  const [whole, fractional = ""] = digits.split(".")
  const integer = (whole || "0").replace(/^0+(?=\d)/, "")
  const fraction = fractional.padEnd(2, "0")
  const zero = /^0+$/.test(integer + fraction)
  return (negative && !zero ? "-" : "") + integer + "." + fraction
}

/** Ambiguous numeric dates remain as printed; locale is not guessed. */
export function normalizeDate(raw: string): string {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw)
  if (iso) return validDate(+iso[1], +iso[2], +iso[3]) ?? raw
  const month = MONTHS.findIndex((m) => raw.toLowerCase().includes(m))
  if (month >= 0) {
    const numbers = raw.match(/\d+/g)!
    return validDate(+numbers[1], month + 1, +numbers[0]) ?? raw
  }
  const numeric = /^(\d{1,2})[/.−-](\d{1,2})[/.−-](\d{4})$/.exec(raw)
  if (numeric) {
    const a = +numeric[1],
      b = +numeric[2],
      year = +numeric[3]
    if (a > 12) return validDate(year, b, a) ?? raw
    if (b > 12) return validDate(year, a, b) ?? raw
    if (a === b) return validDate(year, b, a) ?? raw
  }
  return raw
}

function validDate(year: number, month: number, day: number): string | null {
  if (year < 1000 || month < 1 || month > 12 || day < 1) return null
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]
    ? year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0")
    : null
}

/** All syntactic matches, including overlaps, repeated values and incompatible interpretations. */
export function enumerateCandidates(
  tokens: readonly PdfToken[],
  lines: readonly InvoiceLine[],
  maxCandidates = 50_000,
): InvoiceCandidate[] {
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates <= 0)
    throw new Error("Candidate limit must be a positive safe integer")
  const tokenMap = new Map(tokens.map((t) => [t.id, t]))
  const out: InvoiceCandidate[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    const add = (type: CandidateType, start: number, end: number, normalized?: string) => {
      const rawValue = line.text.slice(start, end)
      if (!rawValue.trim()) return
      const normalizedValue = normalized ?? rawValue.trim().replace(/\s+/g, " ")
      const key = [line.id, start, end, type, normalizedValue].join(":")
      if (seen.has(key)) return
      const spans = line.tokens.filter((s) => s.end > start && s.start < end)
      if (!spans.length) throw new Error("Candidate has no source tokens")
      const boxes = spans.map((s) => {
        const t = tokenMap.get(s.tokenId)!
        const from = Math.max(start, s.start) - s.start
        const to = Math.min(end, s.end) - s.start
        return {
          x: t.x + (t.width * from) / t.text.length,
          y: t.y,
          width: (t.width * (to - from)) / t.text.length,
          height: t.height,
        }
      })
      seen.add(key)
      out.push({
        id: out.length,
        type,
        rawValue,
        normalizedValue,
        tokenIds: spans.map((s) => s.tokenId),
        page: line.page,
        bbox: unionBoxes(boxes),
        span: { lineId: line.id, start, end },
      })
      if (out.length > maxCandidates)
        throw new Error("Candidate limit exceeded; refusing to truncate evidence")
    }
    for (const m of line.text.matchAll(DATES))
      add("date", m.index, m.index + m[0].length, normalizeDate(m[0]))
    for (const m of line.text.matchAll(CURRENCIES))
      add("currency", m.index, m.index + m[0].length, CURRENCY[m[0]] ?? m[0])
    for (const m of line.text.matchAll(MONEY)) {
      add("money", m.index, m.index + m[0].length, normalizeMoney(m[0]))
      // A space-grouped figure can also be adjacent table cells. Retain both readings;
      // geometry/classification cannot silently remove the component values.
      if (/\d[ \t\u00a0\u202f]+\d/.test(m[0])) {
        for (const part of m[0].matchAll(/\d+(?:\.\d+)?/g))
          add(
            "money",
            m.index + part.index,
            m.index + part.index + part[0].length,
            normalizeMoney(part[0]),
          )
      }
    }
    for (const m of line.text.matchAll(/(?<!\d)(?:\d{2}[- ]\d{2}[- ]\d{2}|\d{6})(?!\d)/g))
      add("sort_code", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""))
    for (const m of line.text.matchAll(/(?<!\d)(?:\d{8}|\d{4}[ -]\d{4})(?!\d)/g))
      add("account_number", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""))
    for (const m of line.text.matchAll(/\b[A-Za-z]{2}\d{2}/g)) {
      let compact = ""
      const target = IBAN_LENGTH[m[0].slice(0, 2).toUpperCase()]
      for (let i = m.index; i < line.text.length && compact.length < (target ?? 34); i++) {
        const char = line.text[i]
        if (/[ \t]/.test(char)) continue
        if (!/[A-Za-z0-9]/.test(char)) break
        compact += char.toUpperCase()
        if (
          (target ? compact.length === target : compact.length >= 15) &&
          !/[A-Za-z0-9]/.test(line.text[i + 1] ?? "")
        )
          add("iban", m.index, i + 1, compact)
      }
    }
    for (const m of line.text.matchAll(/\b[A-Za-z0-9][A-Za-z0-9._/-]*\b/g)) {
      if (
        /\d/.test(m[0]) ||
        /\b(?:reference|ref|invoice|number|no)\W*$/i.test(line.text.slice(0, m.index))
      )
        add("reference", m.index, m.index + m[0].length)
    }
    // Whole alphabetic runs and word subspans retain unlabelled supplier names.
    for (const m of line.text.matchAll(
      /[A-Za-z0-9][A-Za-z0-9'’&.,-]*(?:[ \t]+(?:&|[A-Za-z0-9][A-Za-z0-9'’&.,-]*))*/g,
    )) {
      add("name", m.index, m.index + m[0].length)
      const words = [...m[0].matchAll(/\S+/g)]
      for (let first = 0; first < words.length; first++) {
        for (let last = first; last < Math.min(words.length, first + 8); last++) {
          const start = m.index + words[first].index
          const end = m.index + words[last].index + words[last][0].length
          add("name", start, end)
        }
      }
    }
    for (const m of line.text.matchAll(
      /\b(?:payment reference|reference|invoice (?:number|no\.?)|invoice #|ref)\s*[:#]?\s+([A-Za-z0-9][A-Za-z0-9 _/-]*)/gi,
    )) {
      const start = m.index + m[0].lastIndexOf(m[1])
      add("reference", start, start + m[1].trimEnd().length)
    }
  }
  return out
    .sort(
      (a, b) =>
        a.page - b.page ||
        a.span.lineId - b.span.lineId ||
        a.span.start - b.span.start ||
        a.span.end - b.span.end ||
        (a.type < b.type ? -1 : a.type > b.type ? 1 : 0),
    )
    .map((c, id) => ({ ...c, id }))
}
