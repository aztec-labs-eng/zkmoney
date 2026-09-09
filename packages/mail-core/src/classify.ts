/**
 * Picks the payable total from an invoice body.
 *
 * A ranking problem, not an extraction one: every currency figure in the signed bytes is a
 * candidate, and a small linear model scores them. Written to survive translation to a circuit, so
 * the scan is linear, the features are integers over bounded windows, the score is a dot product
 * and the winner is an argmax. Completeness of the candidate set is the load-bearing property —
 * if a prover could choose which figures to present it would hide the real total and offer a
 * convenient one — so every byte offset is tested rather than searched.
 *
 * Weights are hand-set until there is a labelled corpus to fit them on.
 */

const SYMBOL: Record<string, string> = { "£": "GBP", "$": "USD", "€": "EUR" }
const CODE = /\b(GBP|USD|EUR)\b/

export interface Candidate {
  offset: number
  cents: bigint
  currency: string
}

/** Every currency figure, in document order. Leading symbol or trailing ISO code. */
export function candidates(body: string): Candidate[] {
  const out: Candidate[] = []
  const re =
    /([£$€])\s?(\d{1,3}(?:,\d{3})*|\d+)[.,](\d{2})|(\d{1,3}(?:,\d{3})*|\d+)[.,](\d{2})\s?(GBP|USD|EUR)\b/g
  for (const m of body.matchAll(re)) {
    const [whole, frac] = m[1] ? [m[2], m[3]] : [m[4], m[5]]
    out.push({
      offset: m.index,
      cents: BigInt(whole.replace(/,/g, "")) * 100n + BigInt(frac),
      currency: m[1] ? SYMBOL[m[1]] : m[6],
    })
  }
  return out
}

/** Longest match wins, so "total before tax" never scores as "total". */
const LABELS: [string, number][] = [
  ["total amount due", 3],
  ["total amount payable", 3],
  ["balance due", 3],
  ["amount due", 3],
  ["total due", 3],
  ["amount payable", 3],
  ["grand total", 3],
  ["total before tax", -2],
  ["total excluding", -2],
  ["total tax", -3],
  ["subtotal", -2],
  ["sub total", -2],
  ["vat", -3],
  ["tax", -3],
  ["total", 2],
  ["amount", 1],
]

function labelScore(body: string, offset: number): number {
  const window = body.slice(Math.max(0, offset - 220), offset).toLowerCase()
  let score = 0
  let longest = -1
  for (const [label, weight] of LABELS) {
    const at = window.lastIndexOf(label)
    if (at < 0 || window.length - (at + label.length) > 120) continue
    if (label.length > longest) {
      longest = label.length
      score = weight
    }
  }
  return score
}

const emphasised = (body: string, offset: number): number =>
  /<b>|<strong>|font-size:\s*(?:[3-9]\d|\d{3})px|font-size:\s*[1-9](?:\.\d+)?em/i.test(
    body.slice(Math.max(0, offset - 120), offset),
  )
    ? 1
    : 0

const WEIGHTS = { repeats: 1.6, label: 1.4, isMax: 1.2, pairSum: 2.0, allSum: 0.6, emph: 0.5 }

export interface Pick {
  cents: bigint
  currency: string
  margin: number
  candidates: number
}

export function classify(body: string): Pick | null {
  const found = candidates(body)
  if (!found.length) return null

  const counts = new Map<bigint, number>()
  for (const c of found) counts.set(c.cents, (counts.get(c.cents) ?? 0) + 1)
  const max = found.reduce((a, c) => (c.cents > a ? c.cents : a), 0n)
  const distinct = [...new Set(found.map((c) => c.cents))]

  const scored = found
    .map((c) => {
      const others = distinct.filter((v) => v !== c.cents)
      // Subtotal + tax = total is the sharpest signal here, and a fraudster cannot dodge it
      // without making the invoice fail to add up.
      const pairSum = others.some((a, i) => others.slice(i + 1).some((b) => a + b === c.cents))
      const allSum = others.reduce((a, b) => a + b, 0n) === c.cents
      const f = {
        repeats: Math.min(counts.get(c.cents) ?? 1, 4),
        label: labelScore(body, c.offset),
        isMax: c.cents === max ? 1 : 0,
        pairSum: pairSum ? 1 : 0,
        allSum: allSum ? 1 : 0,
        emph: emphasised(body, c.offset),
      }
      const score = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).reduce(
        (s, k) => s + WEIGHTS[k] * f[k],
        0,
      )
      return { c, score }
    })
    .sort((a, b) => b.score - a.score || a.c.offset - b.c.offset)

  // Against the best DIFFERENT amount: the same figure repeated is agreement, not ambiguity.
  const rival = scored.find((s) => s.c.cents !== scored[0].c.cents)
  return {
    cents: scored[0].c.cents,
    currency: scored[0].c.currency,
    margin: Math.round((scored[0].score - (rival?.score ?? 0)) * 100) / 100,
    candidates: found.length,
  }
}

// Needs an explicit separator and a digit in the token, or CSS and prose supply endless
// false positives ("border-collapse ... table", "reference" -> "erence").
/** The separator may itself be punctuated - "Invoice No: TC-…" is the commonest form on a real
 *  invoice, and requiring an alphanumeric straight after `no` dropped every one of them. */
const REFERENCE_RE =
  /\b(?:invoice|inv|receipt|bill|statement)\s*(?:no\.?|number|ref(?:erence)?|#|:)[\s:#.]*([A-Za-z0-9][A-Za-z0-9\-\/_]{3,})/i

export const reference = (text: string | null): string | null => {
  const hit = text?.match(REFERENCE_RE)?.[1]
  return hit && /\d/.test(hit) ? hit : null
}

export const decimal = (cents: bigint): string => {
  const neg = cents < 0n
  const abs = neg ? -cents : cents
  return `${neg ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`
}
