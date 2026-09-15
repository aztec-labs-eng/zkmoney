/**
 * `invoice_leaf_lib::sweep` and `::features`, mirrored.
 *
 * The escrow opens the leaves' candidate chain by replaying a list the caller hands it, and that
 * list has to be the records the leaves absorbed — every field of every record, in order. Nothing
 * else can produce them: a leaf publishes a chain value and a count, not its records, so the only
 * way to hold the list is to run the leaf's own scan over the leaf's own window.
 *
 * So this is a port and not an implementation. Every predicate below is `sweep.nr`'s, index for
 * index. A bare figure is a record with currency zero beside a mask of every mark the chunk prints
 * on a word boundary; the escrow reads the document's currency off the union of the masks, where
 * `@obsidion/mail-core`'s classifier reads it off the whole text. Where the two disagree, the leaf
 * is right by definition here, because the leaf is what the chain committed to.
 *
 * The check that it IS a port is `test/tree/candidates.node.test.ts`: it executes the compiled leaf
 * over a body and holds this file's chain against the one the circuit published.
 */

import {
  CHUNK_BYTES,
  CUR_EUR,
  CUR_GBP,
  CUR_USD,
  HALO_BACK,
  MASK_EUR,
  MASK_GBP,
  MASK_USD,
} from "./constants"

/** `invoice_claim::MAX_CHUNK_CANDIDATES` — figures one chunk may own. */
export const MAX_CHUNK_CANDIDATES = 16

/** `sweep::MAX_CHUNK_PROBES` — offsets in one chunk at which the parse may run. */
export const MAX_CHUNK_PROBES = 48

/** `invoice_claim::candidate::LABEL_BIAS`. */
export const LABEL_BIAS = 8

const MAX_WHOLE_DIGITS = 9
const MAX_GROUPS = 2

/** `sweep::DEC_N`: window indices ahead of a digit at which a number's decimal tail may start. */
const DEC_N = MAX_WHOLE_DIGITS
const LOOK = 3 + 4 * MAX_GROUPS + 3 + 2

/** The symbols as the eight-bit body carries them. */
const SYM_GBP = 0xa3
const SYM_USD = 0x24
const SYM_EUR = 0x80

const isDigit = (c: number): boolean => c >= 48 && c <= 57
const isAlpha = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const isWord = (c: number): boolean => isDigit(c) || isAlpha(c) || c === 95
/** JS `\s` over eight-bit characters: space, the 9..13 run, and NBSP. */
const isSpace = (c: number): boolean => c === 32 || c === 0xa0 || (c >= 9 && c <= 13)
const isSep = (c: number): boolean => c === 44 || c === 46
const isSymbol = (c: number): boolean => c === SYM_GBP || c === SYM_USD || c === SYM_EUR
const lowerByte = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)
const symbolCode = (c: number): number =>
  c === SYM_GBP ? CUR_GBP : c === SYM_USD ? CUR_USD : CUR_EUR

const isCode = (packed: number): boolean =>
  packed === CUR_GBP || packed === CUR_USD || packed === CUR_EUR

/** The mask bit a code or a symbol names, or zero. */
const maskOf = (currency: number): number =>
  currency === CUR_GBP
    ? MASK_GBP
    : currency === CUR_USD
    ? MASK_USD
    : currency === CUR_EUR
    ? MASK_EUR
    : 0

/** Bytes packed big-endian from window index `i`. Reads past the window are zero. */
function packAt(w: Uint8Array, i: number, n: number): number {
  let p = 0
  for (let j = 0; j < n; j++) p = p * 256 + (w[i + j] ?? 0)
  return p
}

const at = (b: Uint8Array, i: number): number => b[i] ?? 0

/** `sweep::Byte`: one byte, classified. */
interface Byte {
  digit: boolean
  space: boolean
  symbol: boolean
  sep: boolean
  word: boolean
}

const classify = (c: number): Byte => ({
  digit: isDigit(c),
  space: isSpace(c),
  symbol: isSymbol(c),
  sep: isSep(c),
  word: isWord(c),
})

/** `sweep::clear_before`: nothing numeric and no mark touches the front of a number after `prev`. */
const clearBefore = (prev: Byte, prev2: Byte, codeBefore: boolean): boolean =>
  !prev.digit &&
  !(prev.sep && prev2.digit) &&
  !prev.symbol &&
  !(prev.space && prev2.symbol) &&
  !codeBefore

/** One currency figure as the leaf reports it, before its local features are attached. */
interface Num {
  found: boolean
  minor: bigint
  /** First byte past the match, where a trailing mark would start. */
  after: number
}

const NO_NUM: Num = { found: false, minor: 0n, after: 0 }

interface Look {
  digit: boolean[]
  value: bigint[]
  comma: boolean[]
  dot: boolean[]
  sep: boolean[]
}

function lookAt(b: Uint8Array, anchor: number): Look {
  const w: Look = { digit: [], value: [], comma: [], dot: [], sep: [] }
  for (let k = 0; k < LOOK; k++) {
    const c = at(b, anchor + k)
    const d = isDigit(c)
    w.digit.push(d)
    w.value.push(d ? BigInt(c - 48) : 0n)
    w.comma.push(c === 44)
    w.dot.push(c === 46)
    w.sep.push(c === 44 || c === 46)
  }
  return w
}

const decimals = (w: Look, p: number): bigint => w.value[p + 1]! * 10n + w.value[p + 2]!

/** The regex's trailing guard at `q`: nothing numeric may touch the end of a match. */
const tailFree = (w: Look, q: number): boolean => !(w.digit[q]! || (w.sep[q]! && w.digit[q + 1]!))

/** Only one shape can match at a byte, so a hit replaces rather than merges. */
const keep = (out: Num, hit: boolean, minor: bigint, after: number): Num =>
  hit ? { found: true, minor, after } : out

/**
 * The reference regex's figure at the look window's anchor.
 *
 * Three shapes in the alternation's order: `\d{1,3}(?:,\d{3}){1,2}\.\d{2}`, then
 * `\d{1,3}(?:\.\d{3}){1,2},\d{2}`, then `\d{1,9}[.,]\d{2}`, each with `tailFree` behind it. The
 * last separator is always the decimal point and a grouped shape outranks the plain one, so
 * `2.500,00` is 250000; the plain shape reads `12,34` and `12.34` alike. No shape can compete with
 * another, so precedence is one test per shape.
 */
function amountIn(w: Look, anchor: number): Num {
  let out = NO_NUM
  let run = true
  let whole = 0n

  for (let l = 1; l <= MAX_WHOLE_DIGITS; l++) {
    run = run && w.digit[l - 1]!
    whole = whole * 10n + w.value[l - 1]!
    const head = run && !w.digit[l]!

    out = keep(
      out,
      head && w.sep[l]! && w.digit[l + 1]! && w.digit[l + 2]! && tailFree(w, l + 3),
      whole * 100n + decimals(w, l),
      anchor + l + 3,
    )

    if (l <= 3) {
      const commaGroups: boolean[] = new Array(MAX_GROUPS + 1).fill(true)
      const dotGroups: boolean[] = new Array(MAX_GROUPS + 1).fill(true)
      const value: bigint[] = new Array(MAX_GROUPS + 1).fill(whole)
      for (let k = 1; k <= MAX_GROUPS; k++) {
        const p = l + 4 * (k - 1)
        const three = w.digit[p + 1]! && w.digit[p + 2]! && w.digit[p + 3]!
        commaGroups[k] = commaGroups[k - 1]! && w.comma[p]! && three
        dotGroups[k] = dotGroups[k - 1]! && w.dot[p]! && three
        value[k] =
          value[k - 1]! * 1000n + w.value[p + 1]! * 100n + w.value[p + 2]! * 10n + w.value[p + 3]!
      }

      for (let g = 1; g <= MAX_GROUPS; g++) {
        const p = l + 4 * g
        const grouped = (commaGroups[g]! && w.dot[p]!) || (dotGroups[g]! && w.comma[p]!)
        out = keep(
          out,
          head && grouped && w.digit[p + 1]! && w.digit[p + 2]! && tailFree(w, p + 3),
          value[g]! * 100n + decimals(w, p),
          anchor + p + 3,
        )
      }
    }
  }
  return out
}

const amountAt = (b: Uint8Array, start: number): Num => amountIn(lookAt(b, start), start)

/** `\s?` then a `GBP`/`USD`/`EUR` code on a word boundary, starting at `i`. */
function codeAt(w: Uint8Array, i: number): { ok: boolean; currency: number } {
  const tight = packAt(w, i, 3)
  const spaced = packAt(w, i + 1, 3)
  const endsTight = !isWord(at(w, i + 3))
  const endsSpaced = isSpace(at(w, i)) && !isWord(at(w, i + 4))

  let ok = false
  let currency = 0
  for (const want of [CUR_GBP, CUR_USD, CUR_EUR]) {
    if ((tight === want && endsTight) || (spaced === want && endsSpaced)) {
      ok = true
      currency = want
    }
  }
  return { ok, currency }
}

export interface Hit {
  found: boolean
  minor: bigint
  currency: number
}

/**
 * One window index tested for the start of a currency figure.
 *
 * A mark LEADS: a symbol, or a code on a word boundary, then `\s?`, then the number, and the
 * figure starts at the mark. A mark TRAILS: the number, then `\s?`, then a symbol or a code on a
 * word boundary, and the figure starts at the number. A BARE number is the trailing shape without
 * its mark, reported with currency zero. The number shapes refuse a number a mark already leads,
 * which is what stops one figure being reported twice.
 */
export function scanAt(b: Uint8Array, offset: number, end: number): Hit {
  const here = at(b, offset)
  const prev = at(b, offset - 1)
  const prev2 = at(b, offset - 2)

  const symbol = isSymbol(here)
  const codeHere = packAt(b, offset, 3)
  const coded = isCode(codeHere) && !isWord(prev)
  const skip = symbol
    ? 1 + (isSpace(at(b, offset + 1)) ? 1 : 0)
    : 3 + (isSpace(at(b, offset + 3)) ? 1 : 0)
  const led = amountAt(b, offset + skip)
  const lead = (symbol || coded) && led.found
  const leadCurrency = symbol ? symbolCode(here) : codeHere

  const num = amountAt(b, offset)
  const after = codeAt(b, num.after)
  const tight = at(b, num.after)
  const spaced = at(b, num.after + 1)
  const symbolAfter = isSymbol(tight) || (isSpace(tight) && isSymbol(spaced))
  const codeBefore =
    isCode(packAt(b, offset - 3, 3)) || (isSpace(prev) && isCode(packAt(b, offset - 4, 3)))
  const numbered = num.found && clearBefore(classify(prev), classify(prev2), codeBefore)
  const trailCurrency = after.ok
    ? after.currency
    : isSymbol(tight)
    ? symbolCode(tight)
    : symbolAfter
    ? symbolCode(spaced)
    : 0

  const found = (lead || numbered) && offset < end
  const minor = lead ? led.minor : num.minor
  const currency = lead ? leadCurrency : trailCurrency
  return { found, minor: found ? minor : 0n, currency: found ? currency : 0 }
}

/**
 * Offsets the parse is allowed to run at. A leaf whose chunk outruns `MAX_CHUNK_PROBES` is
 * unprovable. A number needs a decimal tail within `DEC_N` ahead, where every shape's head ends.
 * The word boundary before a leading code is `scanAt`'s: a start admitted here and refused there
 * costs a probe, not a figure.
 */
export function couldStart(b: Uint8Array, i: number, end: number): boolean {
  const f = (k: number): Byte => classify(at(b, i + k))
  let decimal = false
  for (let p = 1; p <= DEC_N; p++)
    decimal = decimal || (f(p).sep && f(p + 1).digit && f(p + 2).digit)
  const prev = f(-1)
  const prev2 = f(-2)
  const codeBefore = isCode(packAt(b, i - 3, 3)) || (prev.space && isCode(packAt(b, i - 4, 3)))
  const symbol = f(0).symbol && (f(1).digit || (f(1).space && f(2).digit))
  const code = isCode(packAt(b, i, 3)) && (f(3).digit || (f(3).space && f(4).digit))
  const number = f(0).digit && clearBefore(prev, prev2, codeBefore) && decimal
  return (symbol || code || number) && i < end
}

/**
 * The mask bit of a mark starting at window index `i`: a symbol anywhere, or a code on a word
 * boundary as the classifier's `\b` reads it. Only the chunk's own bytes count; a mark in the
 * forward halo is the next chunk's.
 */
export function markAt(b: Uint8Array, i: number, end: number): number {
  if (i >= end) return 0
  const here = at(b, i)
  if (isSymbol(here)) return maskOf(symbolCode(here))
  const packed = packAt(b, i, 3)
  return isCode(packed) && !isWord(at(b, i - 1)) && !isWord(at(b, i + 3)) ? maskOf(packed) : 0
}

// ---------------------------------------------------------------------------------------------
// features
// ---------------------------------------------------------------------------------------------

/** `features::LABEL_MAX_LEN` — longest label the window scan matches, in bytes. */
export const LABEL_MAX_LEN = 20

const LABEL_GAP = 120
const LABEL_WINDOW = 220
const EMPH_WINDOW = 120

/** `features::LABEL_SPAN` — bytes behind a figure the label scan reads. */
export const LABEL_SPAN = Math.min(LABEL_GAP + LABEL_MAX_LEN, LABEL_WINDOW)

const EMPH_START = LABEL_SPAN - EMPH_WINDOW
const EMPH_WS_MAX = 2
const EMPH_FRAC_MAX = 3

/**
 * `features::LABEL_PACKED` and its weights, in the circuit's order.
 *
 * Order decides ties: the longest matching label wins and the first of a length takes it.
 * `test/tree/labelTable.test.ts` reads the Noir table and holds this against it, because a table
 * that drifts is a chain the escrow cannot open.
 */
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

const packString = (s: string): bigint => {
  let p = 0n
  for (let i = 0; i < s.length; i++) p = p * 256n + BigInt(s.charCodeAt(i))
  return p
}

const LABEL_LEN = LABELS.map(([label]) => label.length)
const LABEL_WEIGHT = LABELS.map(([, weight]) => weight)
const LABEL_PACKED = LABELS.map(([label]) => packString(label))

const windowByte = (win: Uint8Array, i: number): number => (i < LABEL_SPAN ? win[i]! : 0)

function windowPack(win: Uint8Array, p: number, n: number): bigint {
  let acc = 0n
  for (let j = 0; j < n; j++) acc = acc * 256n + BigInt(windowByte(win, p + j))
  return acc
}

const B_TAG = packString("<b>")
const STRONG_TAG = packString("<strong>")
const FONT_SIZE = packString("font-size:")
const PX = packString("px")
const EM = packString("em")

/** `<b>`, `<strong>`, or a `font-size:` large enough to read as emphasis, starting at `p`. */
function emphasisedAt(win: Uint8Array, p: number): boolean {
  let hit = windowPack(win, p, 3) === B_TAG || windowPack(win, p, 8) === STRONG_TAG

  const declared = windowPack(win, p, 10) === FONT_SIZE
  for (let w = 0; w < EMPH_WS_MAX + 1; w++) {
    let gap = true
    for (let x = 0; x < EMPH_WS_MAX; x++) {
      if (x < w) gap = gap && isSpace(windowByte(win, p + 10 + x))
    }
    const q = p + 10 + w
    const c0 = windowByte(win, q)
    const two =
      c0 >= 51 && c0 <= 57 && isDigit(windowByte(win, q + 1)) && windowPack(win, q + 2, 2) === PX
    const three =
      isDigit(c0) &&
      isDigit(windowByte(win, q + 1)) &&
      isDigit(windowByte(win, q + 2)) &&
      windowPack(win, q + 3, 2) === PX
    const lead = c0 >= 49 && c0 <= 57
    let em = lead && windowPack(win, q + 1, 2) === EM
    const dotted = lead && windowByte(win, q + 1) === 46
    for (let f = 1; f < EMPH_FRAC_MAX + 1; f++) {
      let digits = true
      for (let y = 0; y < EMPH_FRAC_MAX; y++) {
        if (y < f) digits = digits && isDigit(windowByte(win, q + 2 + y))
      }
      em = em || (dotted && digits && windowPack(win, q + 2 + f, 2) === EM)
    }
    hit = hit || (declared && gap && (two || three || em))
  }
  return hit
}

/** `label` and `emph` for a figure starting at window index `offset`. */
export function localFeatures(
  b: Uint8Array,
  offset: number,
): { labelBiased: number; emph: boolean } {
  const win = new Uint8Array(LABEL_SPAN)
  for (let k = 0; k < LABEL_SPAN; k++) win[k] = lowerByte(b[offset - LABEL_SPAN + k] ?? 0)

  // `suf[l]` is the last `l` window bytes packed big-endian, so a label of length `l` ends here
  // exactly when `suf[l]` is its packed form.
  const suf: bigint[] = new Array(LABEL_MAX_LEN + 1).fill(0n)
  const applies: boolean[] = new Array(LABELS.length).fill(false)
  for (let k = 0; k < LABEL_SPAN; k++) {
    const c = BigInt(win[k]!)
    for (let s = 0; s < LABEL_MAX_LEN; s++) {
      const l = LABEL_MAX_LEN - s
      suf[l] = suf[l - 1]! * 256n + c
    }
    if (k + 1 >= LABEL_MAX_LEN) {
      for (let l = 0; l < LABELS.length; l++) {
        applies[l] = applies[l]! || suf[LABEL_LEN[l]!]! === LABEL_PACKED[l]!
      }
    }
  }

  let label = 0
  let longest = 0
  for (let l = 0; l < LABELS.length; l++) {
    if (applies[l]! && LABEL_LEN[l]! > longest) {
      longest = LABEL_LEN[l]!
      label = LABEL_WEIGHT[l]!
    }
  }

  let emph = false
  for (let p = EMPH_START; p < LABEL_SPAN; p++) emph = emph || emphasisedAt(win, p)

  return { labelBiased: label + LABEL_BIAS, emph }
}

// ---------------------------------------------------------------------------------------------
// the chunk
// ---------------------------------------------------------------------------------------------

/** One record, as `invoice_claim::candidate::CandidateRecord` carries it. */
export interface CandidateRecord {
  /** Body offset, not window index. */
  offset: number
  minor: bigint
  currency: number
  labelBiased: number
  emph: boolean
}

/** A body the leaf could not prove, named before a proof pays for finding out. */
export class ChunkOverflow extends Error {
  constructor(reason: string, readonly chunkIndex: number) {
    super(reason)
    this.name = "ChunkOverflow"
  }
}

export interface ChunkSweep {
  records: CandidateRecord[]
  /** `MASK_*` bits for every mark the chunk's own bytes print on a word boundary. */
  currencyMask: number
}

/**
 * Every currency figure starting in one chunk, in increasing body offset, and the mask of every
 * currency mark it prints.
 *
 * `window` must be the bytes the leaf was given — sealed, for a final chunk, since the circuit
 * sweeps the sealed window and not the raw one.
 */
export function sweepWindow(
  window: Uint8Array,
  startOffset: number,
  byteLen: number,
  chunkIndex = 0,
): ChunkSweep {
  const end = HALO_BACK + byteLen

  let probes = 0
  let currencyMask = 0
  const out: CandidateRecord[] = []
  for (let t = 0; t < CHUNK_BYTES; t++) {
    const i = HALO_BACK + t
    currencyMask |= markAt(window, i, end)
    if (!couldStart(window, i, end)) continue
    probes += 1
    if (probes > MAX_CHUNK_PROBES) {
      throw new ChunkOverflow(
        "chunk has more currency-figure starts than the scan admits",
        chunkIndex,
      )
    }
    const hit = scanAt(window, i, end)
    if (!hit.found) continue
    if (out.length === MAX_CHUNK_CANDIDATES) {
      throw new ChunkOverflow(
        "chunk carries more currency figures than MAX_CHUNK_CANDIDATES",
        chunkIndex,
      )
    }
    const { labelBiased, emph } = localFeatures(window, i)
    out.push({
      offset: startOffset + i - HALO_BACK,
      minor: hit.minor,
      currency: hit.currency,
      labelBiased,
      emph,
    })
  }
  return { records: out, currencyMask }
}

/** `sweepWindow`'s records alone. */
export const sweepChunk = (
  window: Uint8Array,
  startOffset: number,
  byteLen: number,
  chunkIndex = 0,
): CandidateRecord[] => sweepWindow(window, startOffset, byteLen, chunkIndex).records

/** Zero the window past the body's last byte, as `invoice_leaf_lib::seal` does for a final chunk. */
export function seal(window: Uint8Array, byteLen: number): Uint8Array {
  const sealed = window.slice()
  sealed.fill(0, HALO_BACK + byteLen)
  return sealed
}
