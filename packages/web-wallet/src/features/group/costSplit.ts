/**
 * The add-a-cost form's filled-in split. Every mode opens with each member's part already there,
 * and switching mode carries the parts over. Works in whole cents, the precision a typed amount has.
 */
import type { GroupSplitKind } from "@obsidion/front-core"

/** Typed dollars as cents, or undefined when the text is not a 2-decimal amount. */
export function toCents(text: string): bigint | undefined {
  const m = /^\s*(\d*)(?:[.,](\d{0,2}))?\s*$/.exec(text)
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return undefined
  return BigInt(m[1] || "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0")
}

/** `4650n` → `"46.50"`, the text an amount field holds. */
export function centsText(cents: bigint): string {
  const c = cents < 0n ? 0n : cents
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`
}

/** `total` over `weights`, largest remainder first, so the parts always add up to the total. */
export function spread(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((a, w) => a + w, 0n)
  if (sum <= 0n || total <= 0n) return weights.map(() => 0n)
  const parts = weights.map((w) => (total * w) / sum)
  const order = weights
    .map((w, i) => ({ i, rem: (total * w) % sum }))
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1))
  let left = total - parts.reduce((a, p) => a + p, 0n)
  for (const { i } of order) {
    if (left <= 0n) break
    parts[i]! += 1n
    left -= 1n
  }
  return parts
}

/**
 * Each member's amount in the Amounts mode: what they typed, and the rest of the total shared
 * equally by everyone they have not typed for.
 */
export function filledAmounts(
  total: string,
  between: string[],
  typed: Record<string, string>,
): Record<string, string> {
  const cents = toCents(total) ?? 0n
  const open = between.filter((tag) => typed[tag] === undefined)
  const fixed = between
    .filter((tag) => typed[tag] !== undefined)
    .reduce((a, tag) => a + (toCents(typed[tag]!) ?? 0n), 0n)
  const rest = spread(
    cents > fixed ? cents - fixed : 0n,
    open.map(() => 1n),
  )
  const out: Record<string, string> = {}
  for (const tag of between) {
    const i = open.indexOf(tag)
    out[tag] = i >= 0 ? centsText(rest[i]!) : typed[tag]!
  }
  return out
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b))

/** Whole-number shares in the same ratio as `amounts`. */
export function sharesFromAmounts(
  between: string[],
  amounts: Record<string, string>,
): Record<string, string> {
  const cents = between.map((tag) => toCents(amounts[tag] ?? "") ?? 0n)
  const d = cents.reduce((a, c) => (c > 0n ? gcd(a, c) : a), 0n)
  const out: Record<string, string> = {}
  between.forEach((tag, i) => {
    out[tag] = d > 0n && cents[i]! > 0n ? String(cents[i]! / d) : "1"
  })
  return out
}

/** Each member's part of `total` in whole cents under the current mode. */
export function partsInCents(
  total: string,
  between: string[],
  kind: GroupSplitKind,
  weights: Record<string, string>,
): Record<string, bigint> {
  const cents = toCents(total) ?? 0n
  const w = between.map((tag) => {
    if (kind === "equal") return 1n
    if (kind === "shares") return /^\d+$/.test(weights[tag] ?? "") ? BigInt(weights[tag]!) : 0n
    return toCents(weights[tag] ?? "") ?? 0n
  })
  const parts = kind === "exact" ? w : spread(cents, w)
  return Object.fromEntries(between.map((tag, i) => [tag, parts[i]!]))
}

/**
 * The weights a mode opens with, carried over from the parts the form shows now. Amounts are left
 * untyped when they are an even split, so they keep following the total.
 */
export function carryOver(
  to: GroupSplitKind,
  total: string,
  between: string[],
  parts: Record<string, bigint>,
): { weights: Record<string, string>; typed: Record<string, string> } {
  const amounts = Object.fromEntries(between.map((tag) => [tag, centsText(parts[tag] ?? 0n)]))
  if (to === "shares") return { weights: sharesFromAmounts(between, amounts), typed: {} }
  if (to === "exact") {
    const even = partsInCents(total, between, "equal", {})
    const isEven = between.every((tag) => even[tag] === parts[tag])
    return { weights: {}, typed: isEven ? {} : amounts }
  }
  return { weights: {}, typed: {} }
}
