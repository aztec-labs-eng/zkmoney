/**
 * `invoice_leaf_lib::sweep` and `::features`, mirrored.
 *
 * The escrow opens the leaves' candidate chain by replaying a list the caller hands it, and that
 * list has to be the records the leaves absorbed — every field of every record, in order. Nothing
 * else can produce them: a leaf publishes a chain value and a count, not its records, so the only
 * way to hold the list is to run the leaf's own scan over the leaf's own window.
 *
 * So this is a port and not an implementation. Every predicate below is `sweep.nr`'s, index for
 * index, including the places where that scan has fallen behind `@obsidion/mail-core`'s classifier —
 * the currency mark a figure must carry, the comma-form backtrack, `could_start`. Where the two
 * disagree, the leaf is right by definition here, because the leaf is what the chain committed to.
 *
 * The check that it IS a port is `test/tree/candidates.node.test.ts`: it executes the compiled leaf
 * over a body and holds this file's chain against the one the circuit published.
 */

import { CHUNK_BYTES, HALO_BACK } from "./constants"

/** `invoice_claim::MAX_CHUNK_CANDIDATES` — figures one chunk may own. */
export const MAX_CHUNK_CANDIDATES = 16

/** `sweep::MAX_CHUNK_PROBES` — offsets in one chunk at which the parse may run. */
export const MAX_CHUNK_PROBES = 48

/** `invoice_claim::candidate::LABEL_BIAS`. */
export const LABEL_BIAS = 8

const MAX_WHOLE_DIGITS = 9
const MAX_GROUPS = 2

const NUM_MAX_REACH = Math.max(MAX_WHOLE_DIGITS + 3, 3 + 4 * MAX_GROUPS + 3)
const NUM_MIN_REACH = 1 + 3
const CODE_LO = NUM_MIN_REACH
const CODE_HI = NUM_MAX_REACH + 1
const CODE_N = CODE_HI - CODE_LO + 1
const LOOK = 15

/** ISO-4217 codes packed big-endian, and the symbols as the eight-bit body carries them. */
const CUR_GBP = 0x474250
const CUR_USD = 0x555344
const CUR_EUR = 0x455552
const SYM_GBP = 0xa3
const SYM_USD = 0x24
const SYM_EUR = 0x80

const isDigit = (c: number): boolean => c >= 48 && c <= 57
const isAlpha = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const isWord = (c: number): boolean => isDigit(c) || isAlpha(c) || c === 95
/** JS `\s` over eight-bit characters: space, the 9..13 run, and NBSP. */
const isSpace = (c: number): boolean => c === 32 || c === 0xa0 || (c >= 9 && c <= 13)
const isSymbol = (c: number): boolean => c === SYM_GBP || c === SYM_USD || c === SYM_EUR
const lowerByte = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)

const isCode = (packed: number): boolean =>
  packed === CUR_GBP || packed === CUR_USD || packed === CUR_EUR

/** Bytes packed big-endian from window index `i`. Reads past the window are zero. */
function packAt(w: Uint8Array, i: number, n: number): number {
  let p = 0
  for (let j = 0; j < n; j++) p = p * 256 + (w[i + j] ?? 0)
  return p
}

/** One currency figure as the leaf reports it, before its local features are attached. */
interface Num {
  found: boolean
  minor: bigint
  /** First byte past the match, where a trailing currency code would start. */
  after: number
}

const NO_NUM: Num = { found: false, minor: 0n, after: 0 }

interface Look {
  digit: boolean[]
  value: bigint[]
  comma: boolean[]
  sep: boolean[]
}

function lookAt(b: Uint8Array, anchor: number): Look {
  const w: Look = { digit: [], value: [], comma: [], sep: [] }
  for (let k = 0; k < LOOK; k++) {
    const c = b[anchor + k] ?? 0
    const d = isDigit(c)
    w.digit.push(d)
    w.value.push(d ? BigInt(c - 48) : 0n)
    w.comma.push(c === 44)
    w.sep.push(c === 44 || c === 46)
  }
  return w
}

const decimals = (w: Look, p: number): bigint => w.value[p + 1]! * 10n + w.value[p + 2]!

/** Only one shape can match at a byte, so a hit replaces rather than merges. */
const keep = (out: Num, hit: boolean, minor: bigint, after: number): Num =>
  hit ? { found: true, minor, after } : out

/**
 * The reference regex's number at the look window's anchor.
 *
 * `\d{1,3}(?:,\d{3})*|\d+` then `[.,]` then exactly two digits, comma-form first. The comma form
 * backtracks: with a maximal run of G groups, either the separator after group G opens the
 * decimals, or the comma OPENING group G is read as the decimal point.
 */
function amountIn(w: Look, anchor: number): Num {
  let out = NO_NUM
  let run = true
  let whole = 0n

  for (let l = 1; l <= MAX_WHOLE_DIGITS; l++) {
    run = run && w.digit[l - 1]!
    whole = whole * 10n + w.value[l - 1]!
    const head = run && !w.digit[l]!

    if (l <= 3) {
      const groups: boolean[] = new Array(MAX_GROUPS + 2).fill(true)
      const value: bigint[] = new Array(MAX_GROUPS + 2).fill(whole)
      for (let k = 1; k < MAX_GROUPS + 2; k++) {
        const p = l + 4 * (k - 1)
        groups[k] =
          groups[k - 1]! && w.comma[p]! && w.digit[p + 1]! && w.digit[p + 2]! && w.digit[p + 3]!
        value[k] =
          value[k - 1]! * 1000n +
          w.value[p + 1]! * 100n +
          w.value[p + 2]! * 10n +
          w.value[p + 3]!
      }

      for (let g = 0; g < MAX_GROUPS + 1; g++) {
        const widest = head && groups[g]! && !groups[g + 1]!
        const p = l + 4 * g
        const greedy = w.sep[p]! && w.digit[p + 1]! && w.digit[p + 2]!
        out = keep(out, widest && greedy, value[g]! * 100n + decimals(w, p), anchor + p + 3)
        if (g >= 1) {
          const q = l + 4 * (g - 1)
          out = keep(out, widest && !greedy, value[g - 1]! * 100n + decimals(w, q), anchor + q + 3)
        }
      }
    } else {
      const hit = head && w.sep[l]! && w.digit[l + 1]! && w.digit[l + 2]!
      out = keep(out, hit, whole * 100n + decimals(w, l), anchor + l + 3)
    }
  }
  return out
}

const amountAt = (b: Uint8Array, start: number): Num => amountIn(lookAt(b, start), start)

/** `\s?` then a `GBP`/`USD`/`EUR` code on a word boundary, starting at `i`. */
function codeAt(w: Uint8Array, i: number): { ok: boolean; currency: number } {
  const tight = packAt(w, i, 3)
  const spaced = packAt(w, i + 1, 3)
  const endsTight = !isWord(w[i + 3] ?? 0)
  const endsSpaced = isSpace(w[i] ?? 0) && !isWord(w[i + 4] ?? 0)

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
 * A leading symbol with an optional space then the number, or the number followed by an optional
 * space and a code on a word boundary. The code form refuses to start inside another figure, which
 * is what stops the tail of one figure being reported as a second.
 */
export function scanAt(b: Uint8Array, offset: number, end: number): Hit {
  const here = amountAt(b, offset)
  const next = amountAt(b, offset + 1)
  const after = amountAt(b, offset + 2)

  const symbol = b[offset] ?? 0
  const symbolCode = symbol === SYM_GBP ? CUR_GBP : symbol === SYM_USD ? CUR_USD : CUR_EUR

  const lead = isSymbol(symbol) && (next.found || (isSpace(b[offset + 1] ?? 0) && after.found))
  const leadMinor = next.found ? next.minor : after.minor

  const prev = b[offset - 1] ?? 0
  const insideFigure =
    isDigit(prev) || prev === 44 || isSymbol(prev) || (isSpace(prev) && isSymbol(b[offset - 2] ?? 0))
  const coded = codeAt(b, here.after)
  const trail = here.found && coded.ok && !insideFigure

  const found = (lead || trail) && offset < end
  const minor = lead ? leadMinor : here.minor
  const currency = lead ? symbolCode : coded.currency
  return { found, minor: found ? minor : 0n, currency: found ? currency : 0 }
}

/** Offsets the parse is allowed to run at. A leaf whose chunk outruns `MAX_CHUNK_PROBES` is unprovable. */
export function couldStart(b: Uint8Array, i: number, end: number): boolean {
  let near = false
  for (let d = 0; d < CODE_N; d++) near = near || isCode(packAt(b, i + CODE_LO + d, 3))
  const here = b[i] ?? 0
  const lead =
    isSymbol(here) && (isDigit(b[i + 1] ?? 0) || (isSpace(b[i + 1] ?? 0) && isDigit(b[i + 2] ?? 0)))
  const prev = b[i - 1] ?? 0
  const trail = isDigit(here) && !isDigit(prev) && prev !== 44 && !isSymbol(prev) && near
  return (lead || trail) && i < end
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
export function localFeatures(b: Uint8Array, offset: number): { labelBiased: number; emph: boolean } {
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

/**
 * Every currency figure starting in one chunk, in increasing body offset.
 *
 * `window` must be the bytes the leaf was given — sealed, for a final chunk, since the circuit
 * sweeps the sealed window and not the raw one.
 */
export function sweepChunk(
  window: Uint8Array,
  startOffset: number,
  byteLen: number,
  chunkIndex = 0,
): CandidateRecord[] {
  const end = HALO_BACK + byteLen

  let probes = 0
  const out: CandidateRecord[] = []
  for (let t = 0; t < CHUNK_BYTES; t++) {
    const i = HALO_BACK + t
    if (!couldStart(window, i, end)) continue
    probes += 1
    if (probes > MAX_CHUNK_PROBES) {
      throw new ChunkOverflow("chunk has more currency-figure starts than the scan admits", chunkIndex)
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
  return out
}

/** Zero the window past the body's last byte, as `invoice_leaf_lib::seal` does for a final chunk. */
export function seal(window: Uint8Array, byteLen: number): Uint8Array {
  const sealed = window.slice()
  sealed.fill(0, HALO_BACK + byteLen)
  return sealed
}
