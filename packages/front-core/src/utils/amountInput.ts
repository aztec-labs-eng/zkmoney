const SEPARATORS: ReadonlySet<string> = new Set([",", "٫", "．", "，"])

// Every decimal digit the runtime can format, keyed by glyph. Algorithmic systems (roman…) are filtered out.
const DIGITS: ReadonlyMap<string, string> = new Map(
  Intl.supportedValuesOf("numberingSystem").flatMap((numberingSystem) =>
    Array.from({ length: 10 }, (_, d) => {
      const glyph = new Intl.NumberFormat("en", { numberingSystem }).format(d)
      return /^\p{Nd}$/u.test(glyph) ? [[glyph, String(d)] as const] : []
    }).flat(),
  ),
)

/**
 * Ungrouped amount entry: dot, comma or Arabic decimal separators and localized digits folded to
 * ASCII, every other character kept so validation still sees it. Never goes through a JS number.
 */
export function normalizeAmountInput(text: string): string {
  return Array.from(text, (c) => (SEPARATORS.has(c) ? "." : DIGITS.get(c) ?? c)).join("")
}

/** After decimal syntax/precision validation, can the UI's number preserve every cent? */
export function isSafeAmountNumber(text: string): boolean {
  const [whole, fraction = ""] = text.split(".")
  const digits = fraction.replace(/0+$/, "")
  return String(Number(text)) === `${BigInt(whole || "0")}${digits && `.${digits}`}`
}
