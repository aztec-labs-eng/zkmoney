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
 * Arithmetic outranks vocabulary, and that ordering is what the weights encode. An invoice's own
 * sums are language- and template-independent and cannot be faked without the document failing to
 * add up, where the label vocabulary is open-ended and loses to every new template. So a figure
 * that is the largest AND the sum of two others clears the best-labelled rival by `MIN_MARGIN` on
 * its own, and labels only decide what the sums leave tied.
 *
 * Weights are hand-set until there is a labelled corpus to fit them on.
 */

/**
 * The currency a body is written in, or nothing when it names more or less than one.
 *
 * One currency per document is what makes the arithmetic below sound: `pairSum` adds two figures
 * together, and adding pounds to euros is a sum that means nothing. It is also what lets a figure
 * be a candidate without a symbol of its own, which is the ordinary case on an invoice: the
 * currency is declared once, in a column heading or a totals row, and every figure under it is
 * bare.
 */
export function documentCurrency(body: string): string | null {
  const seen = new Set<string>()
  for (const m of body.matchAll(/[\xa3$\u20ac]|\b(?:GBP|USD|EUR)\b/g)) seen.add(MARK[m[0]]!)
  return seen.size === 1 ? [...seen][0]! : null
}

const MARK: Record<string, string> = {
  "\xa3": "GBP",
  "$": "USD",
  "\u20ac": "EUR",
  "GBP": "GBP",
  "USD": "USD",
  "EUR": "EUR",
}

/**
 * A money figure: two decimals behind a separator, under either grouping convention.
 *
 * `1,234.56` and `1.234,56` are the same amount written by an English and a German producer, so
 * both groupings are read and the LAST separator is always the decimal point. Ordering matters:
 * the grouped shapes are tried first, or `2.500,00` would read as 2.50.
 *
 * Nothing numeric may touch either end. That guard is what keeps a date out: `02.08.2026` offers
 * `02.08`, and the `.2` behind it refuses the match. It is the same guard that stops a digit
 * inside a longer number starting one of its own.
 *
 * The digit and group counts are the circuit's, so a run this reads is a run it can parse. A
 * longer one is no figure on either side rather than a figure here and an unprovable body there.
 */
export const MAX_WHOLE_DIGITS = 9
export const MAX_GROUPS = 2

const FIGURE =
  /(?<!\d)(?<!\d[.,])(?:\d{1,3}(?:,\d{3}){1,2}\.\d{2}|\d{1,3}(?:\.\d{3}){1,2},\d{2}|\d{1,9}[.,]\d{2})(?![.,]?\d)/g

const minorUnits = (figure: string): bigint => {
  const point = Math.max(figure.lastIndexOf("."), figure.lastIndexOf(","))
  return (
    BigInt(figure.slice(0, point).replace(/[.,]/g, "")) * 100n + BigInt(figure.slice(point + 1))
  )
}

export interface Candidate {
  offset: number
  cents: bigint
  currency: string
}

/**
 * Every money figure in the body, in document order.
 *
 * Completeness is the property that matters, so no figure has to carry a currency mark of its own
 * to be here. A body that names no currency, or names two, yields nothing rather than a set whose
 * sums are meaningless.
 */
export function candidates(body: string): Candidate[] {
  const currency = documentCurrency(body)
  if (currency === null) return []
  return [...body.matchAll(FIGURE)].map((m) => ({
    offset: m.index,
    cents: minorUnits(m[0]),
    currency,
  }))
}

/** How far back a label may sit from the figure it labels. */
export const LABEL_WINDOW = 220

/** How far past a label's end the figure may sit and still count as labelled by it. */
export const LABEL_GAP = 120

/** How far back emphasis markup counts. */
export const EMPH_WINDOW = 120

/** Vocabulary is the tie-breaker, not the ranking. Order decides a tie between labels of one length. */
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
  ["sub-total", -2],
  ["vat", -3],
  ["tax", -3],
  ["total", 2],
  ["amount", 1],
  // German, appended so a length tie still resolves to the English label above it. The arithmetic
  // decides the pick on a German invoice either way; these only break the ties it leaves.
  ["rechnungsbetrag", 3],
  ["gesamtbetrag", 3],
  ["zwischensumme", -2],
  ["umsatzsteuer", -3],
  ["gesamt", 2],
  ["brutto", 2],
  ["netto", -2],
  ["summe", 2],
  ["mwst", -3],
]

/**
 * The weight of the label this figure carries, or zero.
 *
 * A label applies to the FIRST figure after it, so `floor`, the offset of the preceding candidate,
 * cuts off any label that ended before it: that label belongs to the figure in between. Row labels
 * on an item table otherwise reach down the column and score every figure under them.
 *
 * Among the labels that do reach, the nearest end wins. A totals block prints its rows one after
 * another, and taking the longest match anywhere in the window let "total tax" claim the row below
 * it. Ties on end position go to the longest, so "total before tax" still beats the "total" inside
 * it.
 */
function labelScore(body: string, offset: number, floor: number): number {
  const start = Math.max(0, offset - LABEL_WINDOW)
  const window = body.slice(start, offset).toLowerCase()
  let score = 0
  let nearest = -1
  let longest = -1
  for (const [label, weight] of LABELS) {
    // The last occurrence has the largest end, so it is the one that best meets both bounds: when
    // it fails either, no earlier occurrence of the same label passes.
    const at = window.lastIndexOf(label)
    if (at < 0) continue
    const end = at + label.length
    if (window.length - end > LABEL_GAP || start + end <= floor) continue
    if (end > nearest || (end === nearest && label.length > longest)) {
      nearest = end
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
  /** The weight of the label attached to this figure, or zero. */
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
 * `isMax` plus `pairSum` is 520 against the 420 the best label carries, so a figure the invoice's
 * own arithmetic points at wins by `MIN_MARGIN` over a rival that only reads well.
 *
 * Hundredths and not decimals because the circuit scores these features in i32 and both
 * implementations pick from the same list. The weights admit exact relations, so two candidates
 * that tie in the circuit differ by an epsilon in IEEE doubles across most of the scores the
 * reachable feature vectors take. A float score settles those by rounding error and never reaches
 * the offset tie-break below, and two different amounts can win on the two sides.
 *
 * Declaration order is the order of the circuit's array, which its weights hash covers.
 */
export const WEIGHTS: Readonly<Features> = {
  repeats: 160,
  label: 140,
  isMax: 120,
  pairSum: 400,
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
    label: labelScore(body, me.offset, found[index - 1]?.offset ?? -1),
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
