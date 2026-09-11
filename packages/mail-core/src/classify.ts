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
 * The arithmetic identifies the GROSS, and on an invoice with a prepayment the gross is not what is
 * owed. `pairSum` finds subtotal + tax and `isMax` finds the biggest figure, and both point at the
 * same row; only the vocabulary knows the difference, because only the vocabulary reads the word
 * that names the remainder. So a figure carrying a label that names ONLY the payable outranks a
 * figure the sums point at, and the sums decide everything the vocabulary leaves unnamed.
 *
 * The payable band is 1120 hundredths and the widest gap the other five features can open is 1110,
 * so within its own reach that band decides: a figure named as owed takes the pick, and the sums
 * separate the rest. Its reach is what bounds it — the label must end within `LABEL_GAP` of the
 * figure with no other candidate in between, and only the words that name the remainder and
 * nothing else are in that band.
 *
 * Weights are fitted against the corpus harness in `@obsidion/mail-extension`
 * (`test/corpus/accuracy`), on the invoices whose embedded EN 16931 XML states BT-115.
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
  // Each currency named, and whether a figure stands beside one of its marks.
  const named = new Map<string, boolean>()
  for (const m of body.matchAll(MARKS)) {
    const currency = MARK[m[0]]!
    named.set(currency, (named.get(currency) ?? false) || besideFigure(body, m.index, m[0].length))
  }
  if (named.size === 1) return [...named.keys()][0]!
  if (named.size === 0) return null
  // A page in two currencies says under a label which it is written in, or it says nothing. A
  // symbol that never stands beside a figure names none, as a font's stray glyph does not.
  const declared = new Set([...body.matchAll(DECLARED)].map((m) => m[1]!.toUpperCase()))
  if (declared.size === 1) return [...declared][0]!
  const beside = [...named].filter(([, touches]) => touches).map(([currency]) => currency)
  return beside.length === 1 ? beside[0]! : null
}

const MARKS = /[\xa3$\u20ac]|\b(?:GBP|USD|EUR)\b/g
/** `Währung: GBP`, `Currency: USD`, the currency word right before the colon. */
const DECLARED = /(?:currency|w[äa]hrung|devise|valuta)\s*[:=]\s*(GBP|USD|EUR)\b/gi

/** A money figure within one space on either side of the mark, on its line. */
function besideFigure(body: string, at: number, len: number): boolean {
  return (
    MONEY_BEFORE.test(body.slice(Math.max(0, at - 16), at)) ||
    MONEY_AFTER.test(body.slice(at + len, at + len + 16))
  )
}

const MONEY = String.raw`\d{1,3}(?:,\d{3}){1,2}\.\d{2}|\d{1,3}(?:\.\d{3}){1,2},\d{2}|\d{1,9}[.,]\d{2}`
const MONEY_BEFORE = new RegExp(`(?:${MONEY})[ \\t]?$`)
const MONEY_AFTER = new RegExp(`^[ \\t]?(?:${MONEY})(?![.,]?\\d)`)

/** The currency a figure carries on its own, when it has a mark within one space of it. */
function markedWith(body: string, start: number, end: number): string | null {
  const before = body
    .slice(Math.max(0, start - 4), start)
    .match(/(?:\b(GBP|USD|EUR)|([\xa3$\u20ac]))[ \t]?$/)
  if (before) return MARK[before[1] ?? before[2]!]!
  const after = body.slice(end, end + 4).match(/^[ \t]?(?:(GBP|USD|EUR)\b|([\xa3$\u20ac]))/)
  return after ? MARK[after[1] ?? after[2]!]! : null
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
  // A figure marked in another currency is a conversion the page shows, not an amount in this one.
  return [...body.matchAll(FIGURE)]
    .filter((m) => (markedWith(body, m.index, m.index + m[0].length) ?? currency) === currency)
    .map((m) => ({ offset: m.index, cents: minorUnits(m[0]), currency }))
}

/** How far back a label may sit from the figure it labels. */
export const LABEL_WINDOW = 220

/** How far past a label's end the figure may sit and still count as labelled by it. */
export const LABEL_GAP = 120

/** How far back emphasis markup counts. */
export const EMPH_WINDOW = 120

/**
 * What each label says the figure beside it IS. Order decides a tie between labels of one length.
 *
 * Only the first band names the payable and nothing else: "Zahlbetrag", "Solde à payer", "Amount
 * due", "Residual" are words a producer does not use for a total a prepayment reduces. A "Total"
 * says a row is a total without saying which, which is true of the gross too, so it separates a
 * totals row from a line item and no more — +1, because a "TOTAL HT (EUR)" column heading is the
 * same word as the row that names the payable. Nothing sits between 1 and 8: a gross printed four
 * times and summing two ways scores 1360 under a +1 word, and any wider band would carry it past
 * the 1280 a "Te betalen 0,00" holds on a paid invoice.
 *
 * The zero band is for words that head a column as often as they name a row. "Gesamt" and "Summe"
 * label a line-item column ("Gesamt/€", "Einzelpreis Summe", "Gesamtpreis in €") and reach the
 * first figure under it with the weight a totals row would get; on the row that names the gross
 * they come compounded ("Gesamtbetrag", "Bruttosumme"), and those keep the +1. "VAT ID" is a
 * heading over an identifier, and zero keeps the "vat" inside it from reading a charge as tax.
 *
 * Among the negatives the sign carries the weight and the magnitude barely does. What matters is
 * that a phrase which negates a positive is here to end nearer than it: "Gesamtbetrag der
 * Zuschläge" is total SURCHARGES, and only "zuschl" stops the "gesamtbetrag" inside it.
 *
 * Short forms only. A longer label earns a line only where no shorter one ends where it ends. Every
 * entry costs a windowed comparison per byte in the circuit. "abschl" carries "Abschlag" and
 * "Abschläge" on one line, in ASCII; "kopum" carries "Kopumā" without the letter the circuit's
 * bytes cannot spell.
 *
 * Accents cost more than a byte. Both sides read the body as one byte per character and fold only
 * ASCII, so an accented entry is its Latin-1 bytes in the circuit and matches only where the
 * document prints it in lower case. Every corpus occurrence of the entries that carry one does,
 * and the unaccented "a payer" beside "à payer" is what covers "NET A PAYER". A letter outside
 * Latin-1 has no byte at all, which is why the Czech entry stops at "k úhrad".
 */
export const LABELS: readonly (readonly [string, number])[] = [
  // Names what is still owed.
  ["amount due", 8],
  ["total due", 8],
  ["amount payable", 8],
  ["total payable", 8],
  ["balance due", 8],
  ["residual", 8],
  ["zahlbetrag", 8],
  ["offener betrag", 8],
  ["à payer", 8],
  ["a payer", 8],
  ["te betalen", 8],
  ["a pagar", 8],
  ["k úhrad", 8],
  // Names a total, without saying which.
  ["total", 1],
  ["amount", 1],
  ["incl. vat", 1],
  ["incl vat", 1],
  ["incl. tax", 1],
  ["inc. tax", 1],
  ["gesamtbetrag", 1],
  ["gesamtsumme", 1],
  ["bruttosumme", 1],
  ["endsumme", 1],
  ["rechnungsbetrag", 1],
  ["brutto", 1],
  ["endbetrag", 1],
  ["total ttc", 1],
  ["totaal incl", 1],
  ["kopum", 1],
  ["overall", 1],
  // Heads a column as often as it names a row, or names an identifier.
  ["gesamt", 0],
  ["summe", 0],
  ["vat id", 0],
  // Names a net or base figure.
  ["subtotal", -2],
  ["sub total", -2],
  ["sub-total", -2],
  ["total before tax", -2],
  ["total excluding", -2],
  ["net total", -2],
  ["net of tax", -2],
  ["netto", -2],
  ["nettobetrag", -2],
  ["zwischensumme", -2],
  ["positionssumme", -2],
  ["basisbetrag", -2],
  ["bruttopreis", -2],
  ["ohne ust", -2],
  ["ohne mwst", -2],
  ["total ht", -2],
  ["totaal excl", -2],
  // Names tax.
  ["tax", -3],
  ["vat", -3],
  ["tax total", -3],
  ["tax amount", -3],
  ["mwst", -3],
  ["umsatzsteuer", -3],
  ["steuerbetrag", -3],
  ["total tva", -3],
  ["total iva", -3],
  // Names money already paid, or a surcharge or discount subtotal.
  ["amount paid", -3],
  ["anzahlung", -3],
  ["bereits gezahlt", -3],
  ["abschl", -3],
  ["zuschl", -3],
  ["rabatt", -3],
  ["payé", -3],
  ["remise", -3],
]

/** The label weight that means "the document called this figure the payable". */
export const NAMES_THE_PAYABLE = 3

/**
 * The weight of the label this figure carries, or zero.
 *
 * A label applies to the FIRST figure after it, so `floor`, the offset of the preceding candidate,
 * cuts off any label that ended before it: that label belongs to the figure in between. Row labels
 * on an item table otherwise reach down the column and score every figure under them.
 *
 * Among the labels that do reach, the nearest END wins, ties going to the longest. Row labels vary
 * in length arbitrarily, so length is no evidence of which figure a label belongs to and the
 * longest match in the window reaches past its own figure: on the ZUGFeRD totals block it gives
 * the Zahlbetrag row the "Erhaltene Anzahlungen" above it. The tie-break is what keeps a compound
 * whole — "Total € Incl. VAT" reads as "incl. vat" rather than as the "vat" ending with it.
 */
function labelScore(body: string, offset: number, floor: number): number {
  const start = Math.max(0, offset - LABEL_WINDOW)
  const window = lower(body.slice(start, offset))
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

/** The circuit's `lower_byte`: ASCII only, so "À" stays what it is on both sides. */
const lower = (text: string): string => text.replace(/[A-Z]/g, (c) => c.toLowerCase())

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
  /** The document does not describe this figure, it names it as the one still owed. */
  named: number
}

export const REPEATS_CAP = 4

/**
 * Weights in hundredths, which is the unit the model scores in.
 *
 * `isMax` plus `pairSum` is 520, which the payable band's 1120 clears and every other band loses
 * to: the sums decide except where a word names the remainder outright.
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
  named: 860,
}

/**
 * Smallest `named` weight that puts a named payable above any rival's arithmetic.
 *
 * The most a figure can score without being named is every arithmetic feature at once; a named one
 * already carries `NAMES_THE_PAYABLE` label weight towards that. `weightsAreSound` holds the
 * relation against the table above, so re-tuning any other weight fails a test rather than quietly
 * handing the ranking back to the sums.
 */
export const NAMED_FLOOR =
  WEIGHTS.repeats * REPEATS_CAP +
  WEIGHTS.isMax +
  WEIGHTS.pairSum +
  WEIGHTS.allSum +
  WEIGHTS.emph -
  WEIGHTS.label * NAMES_THE_PAYABLE

export const weightsAreSound = (): boolean => WEIGHTS.named > NAMED_FLOOR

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
  // Subtotal + tax = total, which a fraudster cannot dodge without making the invoice fail to add
  // up. It identifies the gross, so it ranks the figures no label speaks for.
  const pairSum = others.some((a, i) => others.slice(i + 1).some((b) => a + b === me.cents))
  const label = labelScore(body, me.offset, found[index - 1]?.offset ?? -1)
  return {
    repeats: Math.min(set.counts.get(me.cents) ?? 1, REPEATS_CAP),
    label,
    isMax: me.cents === set.max ? 1 : 0,
    pairSum: pairSum ? 1 : 0,
    allSum: others.reduce((a, b) => a + b, 0n) === me.cents ? 1 : 0,
    emph: emphasised(body, me.offset),
    named: label >= NAMES_THE_PAYABLE ? 1 : 0,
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
