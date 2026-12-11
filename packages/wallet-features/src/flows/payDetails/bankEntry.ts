/**
 * How a bank field is typed: the characters it keeps, and for a number banks print in groups, the
 * groups and their separator. The field adds each separator as a group fills, so "11" reads "11-",
 * and its placeholder shows the pattern, a "#" for each character. What it stores is unchanged:
 * each format's own normalizing drops the separators.
 */
import {
  BANK_FORMATS,
  ibanLength,
  type BankFieldKey,
  type BankFormatId,
} from "@obsidion/front-core/headless"

export interface BankEntry {
  /** Digits only, or letters and digits in capitals. */
  chars: "digits" | "code"
  max: number
  groups?: readonly number[]
  separator?: string
  placeholder?: string
}

/** Fields of one fixed length that banks print without separators. */
const FIXED: ReadonlySet<string> = new Set([
  "gb.account",
  "us.routing",
  "ca.institution",
  "ca.transit",
  "mx.clabe",
  "ar.cbu",
  "jp.bankCode",
  "jp.branch",
  "jp.account",
  "hk.bankCode",
  "za.branch",
  "ng.account",
  "br.bankCode",
  "czLocal.bankCode",
])

const pattern = (groups: readonly number[], separator: string) =>
  groups.map((n) => "#".repeat(n)).join(separator)

const grouped = (groups: readonly number[], separator: string): BankEntry => ({
  chars: "digits",
  max: groups.reduce((a, b) => a + b, 0),
  groups,
  separator,
  placeholder: pattern(groups, separator),
})

/**
 * How `key` is typed in `format` for a bank in `country`; none for free text, a bank's name or a
 * Czech or Slovak account, whose optional prefix makes any dash a guess.
 */
export function bankEntry(
  key: BankFieldKey,
  format: BankFormatId,
  country: string,
): BankEntry | undefined {
  const max = BANK_FORMATS[format].fields.find((field) => field.key === key)?.max
  if (max === undefined || key === "bankName" || key === "details") return undefined
  if (key === "account" && format === "czLocal") return undefined
  if (key === "sortCode") return grouped([2, 2, 2], "-")
  if (key === "bsb") return grouped([3, 3], "-")
  // Bank, branch, account and a suffix of two or three digits; the pattern shows two.
  if (key === "account" && format === "nz")
    return { ...grouped([2, 4, 7, 3], "-"), placeholder: pattern([2, 4, 7, 2], "-") }
  if (key === "iban") {
    const length = ibanLength(country)
    const groups = Array.from({ length: Math.ceil((length ?? max) / 4) }, (_, i) =>
      Math.min(4, (length ?? max) - i * 4),
    )
    return {
      chars: "code",
      max: length ?? max,
      groups,
      separator: " ",
      placeholder: length ? country + pattern(groups, " ").slice(2) : undefined,
    }
  }
  if (key === "bic" || key === "ifsc") return { chars: "code", max }
  return {
    chars: "digits",
    max,
    placeholder: FIXED.has(`${format}.${key}`) ? "#".repeat(max) : undefined,
  }
}

const kept = (entry: BankEntry, text: string) =>
  entry.chars === "digits"
    ? text.replace(/\D/g, "")
    : text.replace(/[^A-Za-z0-9]/g, "").toUpperCase()

/** `chars` in the entry's groups, a separator after each full group that has one after it. */
function laidOut(entry: BankEntry, chars: string): string {
  const { groups, separator = "" } = entry
  if (!groups) return chars
  let out = ""
  let at = 0
  for (const [i, size] of groups.entries()) {
    const part = chars.slice(at, at + size)
    if (!part) break
    out += part
    at += size
    if (part.length === size && i < groups.length - 1) out += separator
  }
  return out
}

/** A saved value as the field shows it, and as the row prints it. */
export const bankFieldText = (entry: BankEntry | undefined, value: string): string =>
  entry ? laidOut(entry, kept(entry, value).slice(0, entry.max)) : value

/**
 * The field's text after an edit turned `was` into `typed` with the caret at `caret`, and where the
 * caret goes. Deleting a separator deletes the character before it, as the separator is the field's.
 */
export function typeBankField(
  entry: BankEntry,
  was: string,
  typed: string,
  caret: number,
): { text: string; caret: number } {
  let chars = kept(entry, typed)
  let before = kept(entry, typed.slice(0, caret)).length
  if (typed.length < was.length && chars === kept(entry, was) && before > 0) {
    chars = chars.slice(0, before - 1) + chars.slice(before)
    before -= 1
  }
  const text = laidOut(entry, chars.slice(0, entry.max))
  let at = 0
  for (let seen = 0; at < text.length && seen < before; at++)
    if (kept(entry, text[at]!).length) seen++
  if (at > 0 && text[at] === entry.separator) at++
  return { text, caret: at }
}
