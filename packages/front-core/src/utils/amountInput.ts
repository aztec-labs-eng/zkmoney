const SEPARATORS: ReadonlySet<string> = new Set([",", "٫", "．", "，"])

const DIGITS: ReadonlyMap<string, string> = new Map(
  Intl.supportedValuesOf("numberingSystem").flatMap((numberingSystem) =>
    Array.from({ length: 10 }, (_, d) => {
      const glyph = new Intl.NumberFormat("en", { numberingSystem }).format(d)
      return /^\p{Nd}$/u.test(glyph) ? [[glyph, String(d)] as const] : []
    }).flat(),
  ),
)

export function normalizeAmountInput(text: string): string {
  return Array.from(text, (c) => (SEPARATORS.has(c) ? "." : DIGITS.get(c) ?? c)).join("")
}

export function isSafeAmountNumber(text: string): boolean {
  const [whole, fraction = ""] = text.split(".")
  const digits = fraction.replace(/0+$/, "")
  return String(Number(text)) === `${BigInt(whole || "0")}${digits && `.${digits}`}`
}
