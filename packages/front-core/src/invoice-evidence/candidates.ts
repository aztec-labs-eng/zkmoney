import type { CandidateType, InvoiceCandidate, InvoiceLine, PdfToken } from "@obsidion/core/types"
import { unionBoxes } from "./layout.js"

// Pinned SIX ISO 4217 List One, published 2026-01-01; no runtime locale or network lookup.
// https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
// BGN is retained for older invoices. Unknown explicit codes are also enumerated below.
const CURRENCY_CODES = (
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD " +
  "CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP " +
  "GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR " +
  "KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN " +
  "MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR " +
  "SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN " +
  "UYI UYU UYW UZS VED VES VND VUV WST XAD XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT " +
  "XSU XTS XUA XXX YER ZAR ZMW ZWG BGN"
).split(" ")
const CURRENCY_CODE = CURRENCY_CODES.join("|")
const CURRENCY_MARK = String.raw`(?:US\$|CA\$|AU\$|NZ\$|HK\$|SG\$|${CURRENCY_CODE}|[£€$¥])`
// Attached unknown codes must not make the numeric value disappear at a word boundary.
const MONEY_PREFIX = String.raw`(?:${CURRENCY_MARK}|[A-Z]{3}(?=\d))`
const MONEY_SUFFIX = String.raw`(?:${CURRENCY_MARK}|(?<=\d)[A-Z]{3})`
const MONEY = new RegExp(
  String.raw`(?<![A-Za-z0-9_])(?<!\d[.,/])(?:\([ \t]*)?(?:[+\-−][ \t]*)?(?:${MONEY_PREFIX}[ \t]*)?(?:\d{1,3}(?:[, \u00a0\u202f]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[ \t]*${MONEY_SUFFIX})?(?:[ \t]*\))?(?![A-Za-z0-9_]|[.,/]\d)`,
  "g",
)
// Enumerate both separator conventions. A lone separator followed by three digits can
// mean grouping or decimal precision; both values survive with the same source span.
const COMMA_MONEY = new RegExp(
  String.raw`(?<![A-Za-z0-9_])(?<!\d[.,/])(?:\([ \t]*)?(?:[+\-−][ \t]*)?(?:${MONEY_PREFIX}[ \t]*)?(?:\d{1,3}(?:[. \u00a0\u202f]\d{3})+(?:,\d+)?|\d+(?:,\d+)?|,\d+)(?:[ \t]*${MONEY_SUFFIX})?(?:[ \t]*\))?(?![A-Za-z0-9_]|[.,/]\d)`,
  "g",
)
const CURRENCIES = new RegExp(
  String.raw`US\$|CA\$|AU\$|NZ\$|HK\$|SG\$|[£€$¥]|(?<![A-Za-z_])(?:${CURRENCY_CODE})(?![A-Za-z_])`,
  "g",
)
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

/** The alternate syntax is parsed separately; no locale inference or floating-point coercion. */
function normalizeCommaMoney(raw: string): string {
  return normalizeMoney(raw.replace(/\./g, "").replace(",", "."))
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
  const lineMap = new Map(lines.map((line) => [line.id, line]))
  const addSegments = (
    type: CandidateType,
    segments: InvoiceCandidate["span"][],
    normalized?: string,
  ) => {
    const source = segments.map((segment) => {
      const line = lineMap.get(segment.lineId)
      if (!line) throw new Error("Candidate has no source line")
      return { line, segment }
    })
    const page = source[0].line.page
    if (source.some(({ line }) => line.page !== page))
      throw new Error("Candidate spans multiple pages")
    const rawValue = source
      .map(({ line, segment }) => line.text.slice(segment.start, segment.end))
      .join("\n")
    if (!rawValue.trim()) return
    const normalizedValue = normalized ?? rawValue.trim().replace(/\s+/g, " ")
    const key = JSON.stringify([segments, type, normalizedValue])
    if (seen.has(key)) return
    const sourceTokens = source.flatMap(({ line, segment }) => {
      const spans = line.tokens.filter((s) => s.end > segment.start && s.start < segment.end)
      if (!spans.length) throw new Error("Candidate has no source tokens")
      return spans.map((s) => {
        const t = tokenMap.get(s.tokenId)
        if (!t) throw new Error("Candidate has no source token")
        const from = Math.max(segment.start, s.start) - s.start
        const to = Math.min(segment.end, s.end) - s.start
        return {
          tokenId: s.tokenId,
          box: {
            x: t.x + (t.width * from) / t.text.length,
            y: t.y,
            width: (t.width * (to - from)) / t.text.length,
            height: t.height,
          },
        }
      })
    })
    seen.add(key)
    out.push({
      id: out.length,
      type,
      rawValue,
      normalizedValue,
      tokenIds: [...new Set(sourceTokens.map((s) => s.tokenId))],
      page,
      bbox: unionBoxes(sourceTokens.map((s) => s.box)),
      span: { ...segments[0] },
      ...(segments.length > 1 ? { spans: segments.map((s) => ({ ...s })) } : {}),
    })
    if (out.length > maxCandidates)
      throw new Error("Candidate limit exceeded; refusing to truncate evidence")
  }
  for (const [lineIndex, line] of lines.entries()) {
    const add = (type: CandidateType, start: number, end: number, normalized?: string) =>
      addSegments(type, [{ lineId: line.id, start, end }], normalized)
    for (const m of line.text.matchAll(DATES))
      add("date", m.index, m.index + m[0].length, normalizeDate(m[0]))
    for (const m of line.text.matchAll(CURRENCIES))
      add("currency", m.index, m.index + m[0].length, CURRENCY[m[0]] ?? m[0])
    // Unknown/new codes must not disappear merely because the pinned registry lacks them.
    // Uppercase words alone are not currencies: require an explicit currency field or digits.
    for (const m of line.text.matchAll(/(?<![A-Za-z_])[A-Z]{3}(?![A-Za-z_])/g)) {
      const left = line.text.slice(0, m.index)
      const right = line.text.slice(m.index + m[0].length)
      if (
        /\bcurrency(?:[ \t]+code)?[ \t]*[:=]?[ \t]*$/i.test(left) ||
        /^(?:[ \t]+[+\-−]?|[+−])?(?:\d|\.\d)/.test(right) ||
        /\d[ \t]*$/.test(left)
      )
        add("currency", m.index, m.index + m[0].length, m[0])
    }
    for (const { pattern, normalize } of [
      { pattern: MONEY, normalize: normalizeMoney },
      { pattern: COMMA_MONEY, normalize: normalizeCommaMoney },
    ]) {
      for (const m of line.text.matchAll(pattern)) {
        add("money", m.index, m.index + m[0].length, normalize(m[0]))
        // A space-grouped figure can also be adjacent table cells. Retain both readings;
        // geometry/classification cannot silently remove the component values.
        if (/\d[ \t\u00a0\u202f]+\d/.test(m[0])) {
          for (const chunk of m[0].matchAll(/\S+/g)) {
            for (const part of chunk[0].matchAll(pattern)) {
              const start = m.index + chunk.index + part.index
              add("money", start, start + part[0].length, normalize(part[0]))
            }
          }
        }
      }
    }
    for (const m of line.text.matchAll(/(?<!\d)(?:\d{2}[- ]\d{2}[- ]\d{2}|\d{6})(?!\d)/g))
      add("sort_code", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""))
    for (const m of line.text.matchAll(/(?<!\d)(?:\d{8}|\d{4}[ -]\d{4})(?!\d)/g))
      add("account_number", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""))
    for (const m of line.text.matchAll(/\b[A-Za-z]{2}[ \t]*\d{2}/g)) {
      let compact = ""
      const target = IBAN_LENGTH[m[0].slice(0, 2).toUpperCase()]
      const segments: InvoiceCandidate["span"][] = []
      let stopped = false
      // Adjacent lines on one page only. Each continuation must contribute characters;
      // the 34-character syntax bound also bounds the number of continuation lines.
      for (
        let j = lineIndex;
        j < lines.length && !stopped && compact.length < (target ?? 34);
        j++
      ) {
        const current = lines[j]
        if (current.page !== line.page) break
        const start = j === lineIndex ? m.index : current.text.search(/[^ \t]/)
        if (start < 0) break
        let end = start
        let contributed = false
        for (let i = start; i < current.text.length && compact.length < (target ?? 34); i++) {
          const char = current.text[i]
          if (/[ \t]/.test(char)) continue
          if (!/[A-Za-z0-9]/.test(char)) {
            stopped = true
            break
          }
          compact += char.toUpperCase()
          contributed = true
          end = i + 1
          if (
            (target ? compact.length === target : compact.length >= 15) &&
            !/[A-Za-z0-9]/.test(current.text[i + 1] ?? "")
          )
            addSegments("iban", [...segments, { lineId: current.id, start, end }], compact)
        }
        if (!contributed) break
        segments.push({ lineId: current.id, start, end })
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
