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
 * `classify.nr` scores the same features over the same bytes and has to reach the same figure, so
 * everything here is integer arithmetic in the units that circuit uses.
 *
 * Weights are hand-set until there is a labelled corpus to fit them on.
 */

const SYMBOL: Record<string, string> = { "£": "GBP", "$": "USD", "€": "EUR" }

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

/** How far back a label may sit from the figure it labels. */
export const LABEL_WINDOW = 220

/** How far past a label's end the figure may sit and still count as labelled by it. */
export const LABEL_GAP = 120

/** How far back emphasis markup counts. */
export const EMPH_WINDOW = 120

/** Longest match wins, so "total before tax" never scores as "total". Order decides a length tie. */
export const LABELS: readonly (readonly [string, number])[] = [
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
  const window = body.slice(Math.max(0, offset - LABEL_WINDOW), offset).toLowerCase()
  let score = 0
  let longest = -1
  for (const [label, weight] of LABELS) {
    const at = window.lastIndexOf(label)
    if (at < 0 || window.length - (at + label.length) > LABEL_GAP) continue
    if (label.length > longest) {
      longest = label.length
      score = weight
    }
  }
  return score
}

const emphasised = (body: string, offset: number): number =>
  /<b>|<strong>|font-size:\s*(?:[3-9]\d|\d{3})px|font-size:\s*[1-9](?:\.\d+)?em/i.test(
    body.slice(Math.max(0, offset - EMPH_WINDOW), offset),
  )
    ? 1
    : 0

/** What the model reads off one candidate. Small integers, matching the circuit's `Features`. */
export interface Features {
  /** Occurrences of this exact amount in the body, capped. */
  repeats: number
  /** The weight of the longest label in front of the figure, or zero. */
  label: number
  isMax: number
  /** Two other distinct amounts add up to this one. */
  pairSum: number
  /** Every other distinct amount adds up to this one. */
  allSum: number
  emph: number
}

export const REPEATS_CAP = 4

/**
 * Weights in hundredths, which is the unit the model scores in.
 *
 * Hundredths and not decimals because the circuit scores these features in i32 and both
 * implementations pick from the same list. The weights admit exact relations — `pairSum` is a label
 * step plus `allSum` — so two candidates that tie in the circuit differ by an epsilon in IEEE
 * doubles, in 90 of the 152 distinct scores the reachable feature vectors take. A float score
 * therefore settles those by rounding error and never reaches the offset tie-break below, and two
 * different amounts can win on the two sides.
 *
 * Declaration order is the order of the circuit's array, which its weights hash covers.
 */
export const WEIGHTS: Readonly<Features> = {
  repeats: 160,
  label: 140,
  isMax: 120,
  pairSum: 200,
  allSum: 60,
  emph: 50,
}

const FEATURE_KEYS = Object.keys(WEIGHTS) as (keyof Features)[]

/** Dot product of the features with `WEIGHTS`, in hundredths. */
export const score = (features: Features): number =>
  FEATURE_KEYS.reduce((total, key) => total + WEIGHTS[key] * features[key], 0)

/** Hundredths as a decimal string, for reading. Never fed back into a comparison. */
export const decimalScore = (hundredths: number): string => decimal(BigInt(hundredths))

/** The set-wide work, which is the same for every candidate in a body. */
interface Shared {
  counts: Map<bigint, number>
  max: bigint
  distinct: bigint[]
}

function shared(found: Candidate[]): Shared {
  const counts = new Map<bigint, number>()
  for (const c of found) counts.set(c.cents, (counts.get(c.cents) ?? 0) + 1)
  return {
    counts,
    max: found.reduce((a, c) => (c.cents > a ? c.cents : a), 0n),
    distinct: [...new Set(found.map((c) => c.cents))],
  }
}

function featuresWith(body: string, found: Candidate[], index: number, set: Shared): Features {
  const me = found[index]!
  const others = set.distinct.filter((v) => v !== me.cents)
  // Subtotal + tax = total is the sharpest signal here, and a fraudster cannot dodge it
  // without making the invoice fail to add up.
  const pairSum = others.some((a, i) => others.slice(i + 1).some((b) => a + b === me.cents))
  return {
    repeats: Math.min(set.counts.get(me.cents) ?? 1, REPEATS_CAP),
    label: labelScore(body, me.offset),
    isMax: me.cents === set.max ? 1 : 0,
    pairSum: pairSum ? 1 : 0,
    allSum: others.reduce((a, b) => a + b, 0n) === me.cents ? 1 : 0,
    emph: emphasised(body, me.offset),
  }
}

/** Features for one candidate against the whole set. `classify` shares the set-wide work. */
export const features = (body: string, found: Candidate[], index: number): Features =>
  featuresWith(body, found, index, shared(found))

export interface Pick {
  cents: bigint
  currency: string
  /**
   * Score gap to the best DIFFERENT amount, in the same hundredths as `WEIGHTS`.
   *
   * A body naming one amount has no rival, and the gap is then taken against zero, so the winner's
   * own score stands in for a gap and `MIN_MARGIN` reads as a floor under it: a lone figure under a
   * label the model dislikes is refused with nothing to be ambiguous with. `classify.nr` computes
   * the margin the same way, so the two only move together.
   */
  margin: number
  candidates: number
}

/**
 * Smallest margin a pick may carry, in hundredths.
 *
 * Mirrors `MIN_MARGIN` in the circuit's `main.nr`, which asserts it. A pick below it cannot become
 * a proof, so refusing it here refuses it earlier and with something readable to say.
 */
export const MIN_MARGIN = 100

/** A pick the circuit would refuse. */
export const ambiguous = (pick: Pick): boolean => pick.margin < MIN_MARGIN

export function classify(body: string): Pick | null {
  const found = candidates(body)
  if (!found.length) return null
  const set = shared(found)

  const scored = found
    .map((c, index) => ({ c, score: score(featuresWith(body, found, index, set)) }))
    // Integer scores, so a tie is a tie and the earlier offset takes it, as the circuit's argmax
    // does. Under float weights the sort settled these by rounding error instead.
    .sort((a, b) => b.score - a.score || a.c.offset - b.c.offset)

  // Against the best DIFFERENT amount: the same figure repeated is agreement, not ambiguity.
  const rival = scored.find((s) => s.c.cents !== scored[0]!.c.cents)
  return {
    cents: scored[0]!.c.cents,
    currency: scored[0]!.c.currency,
    margin: scored[0]!.score - (rival?.score ?? 0),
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
