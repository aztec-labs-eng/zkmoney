/**
 * `pdf_text::figures`, mirrored: the tokeniser and its trimmed pen, run once over a page's content
 * stream to produce what every leaf of the page witnesses.
 *
 * The circuit reads a leaf's window byte by byte with one byte behind and two ahead, and the state
 * it carries across a cut is `ScanState`. A single walk over the whole stream with the same
 * lookahead reads exactly what the chain of leaves reads, so the leaves fall out of the walk by
 * snapshotting the state at every `WINDOW_BYTES` boundary. Two passes, because a run's hint is the
 * operator that CLOSES it, and the circuit wants that hint when the run's first string opens: the
 * first pass records what each operator turns out to be, the second draws under those hints. The
 * tokenising itself never depends on a hint, so both passes see the same tokens.
 *
 * The pen is field arithmetic in the circuit, so positions here are signed bigints and are
 * published reduced into the field. Nothing here is trusted by the circuit. A wrong hint, a wrong
 * slot or a wrong text byte makes the leaf unprovable, never misread, so a bug here costs a refusal.
 */

import { decodeGlyph, findFont, type FontTable } from "./font"
import { PageRefused } from "./refused"

export { PageRefused }
import {
  FIELD_MODULUS,
  H_NONE,
  H_QUOTE,
  H_TJ,
  LEAF_BACK,
  LEAF_CONTENT_WINDOW,
  M_ARR,
  M_DICT,
  M_HEX,
  M_IMG_EI,
  M_IMG_ID,
  M_LIT,
  M_NAME,
  M_NUM,
  M_OP,
  M_OUT,
  M_SKIP_DICT,
  M_SKIP_OUT,
  MAX_FONTS,
  MAX_LEAF_CODES,
  MAX_LEAF_RUNS,
  NAME_MAX_LEN,
  NAME_OVERLONG,
  NUM_INT_MAX,
  NUM_SCALE,
  OP_BI,
  OP_BT,
  OP_DQUOTE,
  OP_MAX_LEN,
  OP_OVERLONG,
  OP_QUOTE,
  OP_SLOT,
  OP_TD_LOWER,
  OP_TD_UPPER,
  OP_TF,
  OP_TJ_LOWER,
  OP_TJ_UPPER,
  OP_TM,
  OP_TSTAR,
  OPS,
  SPACE_GAP,
  T_ARR,
  T_NONE,
  T_OTHER,
  T_STR,
  TEXT_BYTES,
  TEXT_UNIT,
  WINDOW_BYTES,
} from "./constants"

/** `figures::ScanState`: the automaton at a cut, field for field. Positions are field elements. */
export interface ScanState {
  mode: number
  ret: number
  litDepth: number
  esc: number
  oct: number
  octN: number
  hexHi: number
  hexHave: boolean
  dictDepth: number
  numNeg: boolean
  numInt: number
  numDot: boolean
  acc: bigint
  accLen: number
  lastName: bigint
  lastTok: number
  shown: number
  hint: number
  drawing: boolean
  sep: boolean
  codeHi: number
  codeHave: boolean
  numFrac: number
  numFdigits: number
  /** The operand stack, `packOps`. */
  ops: bigint
  sizeFx: number
  scaleFx: number
  lineX: bigint
  lineY: bigint
  penX: bigint
  drawnTo: bigint
  drawnY: bigint
  runWidth: bigint
  runNonempty: boolean
}

/** `figures::SCAN_START`. */
export const SCAN_START: Readonly<ScanState> = {
  mode: M_OUT,
  ret: M_OUT,
  litDepth: 0,
  esc: 0,
  oct: 0,
  octN: 0,
  hexHi: 0,
  hexHave: false,
  dictDepth: 0,
  numNeg: false,
  numInt: 0,
  numDot: false,
  acc: 0n,
  accLen: 0,
  lastName: 0n,
  lastTok: T_NONE,
  shown: 0,
  hint: H_NONE,
  drawing: false,
  sep: false,
  codeHi: 0,
  codeHave: false,
  numFrac: 0,
  numFdigits: 0,
  ops: 0n,
  sizeFx: 0,
  scaleFx: NUM_SCALE,
  lineX: 0n,
  lineY: 0n,
  penX: 0n,
  drawnTo: 0n,
  drawnY: 0n,
  runWidth: 0n,
  runNonempty: false,
}

/** The state's tokeniser fields, which the walk keeps as they are published. */
type Tokens = Omit<
  ScanState,
  "ops" | "lineX" | "lineY" | "penX" | "drawnTo" | "drawnY" | "runWidth"
>

/** A signed position as the circuit publishes it. */
export const toFieldElement = (x: bigint): bigint =>
  ((x % FIELD_MODULUS) + FIELD_MODULUS) % FIELD_MODULUS

/** `figures::pack_ops`: the stack as one field, most recent operand in the lowest slot. */
export function packOps(mags: readonly number[], negs: readonly boolean[]): bigint {
  let acc = 0n
  for (let i = OPS - 1; i >= 0; i--)
    acc = acc * OP_SLOT + BigInt(mags[i]!) * 2n + (negs[i] ? 1n : 0n)
  return acc
}

/** The stack a packed field carries. */
export function unpackOps(ops: bigint): { mags: number[]; negs: boolean[] } {
  const mags: number[] = []
  const negs: boolean[] = []
  let rest = ops
  for (let i = 0; i < OPS; i++) {
    const slot = rest % OP_SLOT
    mags.push(Number(slot / 2n))
    negs.push(slot % 2n === 1n)
    rest /= OP_SLOT
  }
  return { mags, negs }
}

/** One leaf of the page, as the walk cut it. */
export interface LeafScan {
  index: number
  offset: number
  len: number
  last: boolean
  /** `LEAF_BACK` bytes behind, the `WINDOW_BYTES` own bytes zero past `len`, `LEAF_FWD` ahead. */
  window: Uint8Array
  stateIn: ScanState
  stateOut: ScanState
  fontIn: number
  fontOut: number
  runHints: Uint8Array
  fontHints: Uint32Array
  glyphHints: Uint32Array
  /** The leaf's own drawn bytes. */
  text: Uint8Array
  /** Offset of `text[0]` in the page's drawn text. */
  textOffset: number
  unmapped: number
}

export interface PageScan {
  leaves: LeafScan[]
  /** The whole page's drawn text: every leaf's, in order. */
  text: Uint8Array
  unmapped: number
}

// ------------------------------------------------------------------------------- byte classes

const isDigit = (c: number): boolean => c >= 48 && c <= 57
const isAlpha = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const isOctal = (c: number): boolean => c >= 48 && c <= 55
/** JS `\s` over eight-bit characters. */
const isSpace = (c: number): boolean => c === 32 || c === 0xa0 || (c >= 9 && c <= 13)
const isNumByte = (c: number): boolean => isDigit(c) || c === 45 || c === 43 || c === 46
const isOpStart = (c: number): boolean => isAlpha(c) || c === 42 || c === 39 || c === 34
const isOpByte = (c: number): boolean => isOpStart(c) || isDigit(c)
const NAME_STOP = new Set([0, 47, 91, 93, 40, 41, 60, 62, 123, 125, 37])
const isNameByte = (c: number): boolean => !isSpace(c) && !NAME_STOP.has(c)
const isSep = (c: number): boolean => c === 46 || c === 44
const isHex = (c: number): boolean => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
const hexVal = (c: number): number =>
  isDigit(c) ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : 0
const ESCAPE: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }
const escapeOf = (c: number): number => ESCAPE[c] ?? c

/** `scan::splits_a_figure`: a space between these would break a figure across its separator. */
export const splitsAFigure = (before: number, after: number): boolean =>
  (isDigit(before) && isSep(after)) || (isSep(before) && isDigit(after))

/** `scan::alone`: a two-letter word standing on its own. */
const alone = (prev: number, c: number, n1: number, n2: number, a: number, b: number): boolean =>
  isSpace(prev) && c === a && n1 === b && (isSpace(n2) || n2 === 0)

// The one move the operand stack makes in a byte, `figures::OPS_*`.
const OPS_HOLD = 0
const OPS_OTHER = 1
const OPS_NUM = 2
const OPS_CLEAR = 3

const TWO64 = 1n << 64n

// ------------------------------------------------------------------------------- the walk

/** What the walk accumulates for the leaf in progress. */
interface LeafSink {
  runHints: number[]
  fontHints: number[]
  glyphHints: number[]
  text: number[]
}

class Walk {
  c: Tokens = { ...SCAN_START }
  /** The pen, signed; `state()` reduces it. */
  lineX = 0n
  lineY = 0n
  penX = 0n
  drawnTo = 0n
  drawnY = 0n
  runWidth = 0n
  /** The operand stack, most recent first; a non-number reads as zero. */
  mags: number[] = Array(OPS).fill(0)
  negs: boolean[] = Array(OPS).fill(false)
  opsMove = OPS_HOLD
  opsMag = 0
  opsNeg = false
  font = MAX_FONTS
  fontWidth = 1
  runIdx = 0
  codeIdx = 0
  unmapped = 0
  /** The last byte drawn on the page, or zero before any. */
  lastDrawn = 0
  /** Operators closed so far over the whole stream. */
  opIndex = 0
  leaf: LeafSink = { runHints: [], fontHints: [], glyphHints: [], text: [] }
  /** What the collecting pass gathers: per operator closed, the hint of the run it closes. */
  readonly collected: number[] = []

  constructor(
    private readonly table: FontTable,
    /** Per operator closed, the hint of the run it closes. Null on the pass that collects them. */
    private readonly wants: number[] | null,
  ) {
    this.c.hint = this.hintFor(0)
  }

  private hintFor(op: number): number {
    return this.wants?.[op] ?? H_NONE
  }

  /** `figures::ScanState` as the circuit carries it across a cut. */
  state(): ScanState {
    return {
      ...this.c,
      ops: packOps(this.mags, this.negs),
      lineX: toFieldElement(this.lineX),
      lineY: toFieldElement(this.lineY),
      penX: toFieldElement(this.penX),
      drawnTo: toFieldElement(this.drawnTo),
      drawnY: toFieldElement(this.drawnY),
      runWidth: toFieldElement(this.runWidth),
    }
  }

  /** One em in the pen's unit, `size * scale`. */
  private em(): bigint {
    return BigInt(this.c.sizeFx) * BigInt(this.c.scaleFx)
  }

  /**
   * `figures::step`. `prev` is the byte before `c`, `n1` and `n2` the two after; `end` says the
   * position is past the stream's last byte, a delimiter to every open token whatever `c` is.
   */
  step(prev: number, c: number, n1: number, n2: number, end: boolean): void {
    const s = this.c
    const m0 = s.mode

    if (m0 === M_SKIP_DICT) s.mode = M_DICT
    else if (m0 === M_SKIP_OUT) s.mode = M_OUT

    // Scalar tokens: a name, a number or an operator continues or closes on this byte.
    const inScalar = m0 === M_NAME || m0 === M_NUM || m0 === M_OP
    const keeps =
      (m0 === M_NAME && isNameByte(c)) ||
      (m0 === M_NUM && isNumByte(c)) ||
      (m0 === M_OP && isOpByte(c))
    const closing = inScalar && !keeps

    if (inScalar && keeps) {
      if (m0 === M_NUM) this.takeDigit(c)
      else {
        const cap = m0 === M_NAME ? NAME_MAX_LEN : OP_MAX_LEN
        if (s.accLen < cap) s.acc = s.acc * 256n + BigInt(c)
        s.accLen += 1
      }
    }
    if (closing) {
      if (m0 === M_NAME) {
        s.lastName =
          s.accLen === 0 || s.accLen > NAME_MAX_LEN ? NAME_OVERLONG + BigInt(s.accLen) : s.acc
        s.lastTok = T_OTHER
        this.opsMove = OPS_OTHER
        s.mode = M_OUT
        s.ret = M_OUT
      } else if (m0 === M_NUM) this.closeNumber()
      else this.closeOperator()
    }

    // Containers: the byte that closed a scalar, or one arriving outside any token, opens what
    // comes next.
    const cmode = s.mode
    const container =
      (closing || m0 === M_OUT || m0 === M_ARR || m0 === M_DICT) &&
      (cmode === M_OUT || cmode === M_ARR || cmode === M_DICT)

    if (container) {
      const dictOpen = c === 60 && n1 === 60
      const dictClose = c === 62 && n1 === 62

      if (cmode === M_DICT) {
        if (dictOpen) {
          s.dictDepth += 1
          s.mode = M_SKIP_DICT
        } else if (dictClose) {
          s.dictDepth -= 1
          s.mode = s.dictDepth === 0 ? M_SKIP_OUT : M_SKIP_DICT
        } else if (c === 40) this.openLiteral(M_DICT)
        else if (c === 60) this.openHex(M_DICT)
      } else {
        const out = cmode === M_OUT
        if (c === 40) this.openLiteral(cmode)
        else if (out && dictOpen) {
          s.dictDepth = 1
          s.mode = M_SKIP_DICT
        } else if (c === 60) this.openHex(cmode)
        else if (isNumByte(c)) {
          s.mode = M_NUM
          s.ret = cmode
          s.numNeg = c === 45
          s.numInt = 0
          s.numDot = false
          s.numFrac = 0
          s.numFdigits = 0
          this.takeDigit(c)
        } else if (out && c === 91) s.mode = M_ARR
        else if (out && c === 47) {
          s.mode = M_NAME
          s.acc = 0n
          s.accLen = 0
        } else if (out && isOpStart(c)) {
          s.mode = M_OP
          s.acc = BigInt(c)
          s.accLen = 1
        } else if (!out && c === 93) {
          s.mode = M_OUT
          s.lastTok = T_ARR
          s.shown += 1
          this.opsMove = OPS_OTHER
        }
      }

      if (s.mode === M_LIT || s.mode === M_HEX) this.openRun()
    }

    // Strings and images, keyed off the mode the byte arrived in.
    let byte = 0
    let have = false
    let closes = false

    if (m0 === M_LIT) {
      ;[byte, have, closes] = this.literalByte(c, n1)
      have = have && !end
      closes = closes || end
    } else if (m0 === M_HEX) {
      ;[byte, have, closes] = this.hexByte(c)
      have = have && !end
      closes = closes || end
    } else if (m0 === M_IMG_ID) {
      if (alone(prev, c, n1, n2, 73, 68)) s.mode = M_IMG_EI
    } else if (m0 === M_IMG_EI) {
      if (alone(prev, c, n1, n2, 69, 73)) s.mode = M_SKIP_OUT
    }

    // Drawn before the run closes, so the padded nibble a hex string ends on is drawn too.
    if (have && s.drawing) {
      const wide = this.fontWidth === 2
      const complete = !wide || s.codeHave
      const code = wide ? s.codeHi * 256 + byte : byte
      if (wide && !s.codeHave) {
        s.codeHi = byte
        s.codeHave = true
      } else {
        s.codeHave = false
      }
      if (complete) this.drawCode(code)
    }

    if (closes) this.closeRun()

    // A byte closes at most one token, so the stack moves once, after every token has been read.
    if (this.opsMove !== OPS_HOLD) {
      const shift = this.opsMove !== OPS_CLEAR
      for (let j = OPS - 1; j >= 1; j--) {
        this.mags[j] = shift ? this.mags[j - 1]! : 0
        this.negs[j] = shift ? this.negs[j - 1]! : false
      }
      const num = this.opsMove === OPS_NUM
      this.mags[0] = num ? this.opsMag : 0
      this.negs[0] = num ? this.opsNeg : false
      this.opsMove = OPS_HOLD
    }
  }

  private openLiteral(ret: number): void {
    const s = this.c
    s.mode = M_LIT
    s.ret = ret
    s.litDepth = 1
    s.esc = 0
    s.oct = 0
    s.octN = 0
    s.hexHi = 0
    s.hexHave = false
  }

  private openHex(ret: number): void {
    const s = this.c
    s.mode = M_HEX
    s.ret = ret
    s.litDepth = 0
    s.esc = 0
    s.oct = 0
    s.octN = 0
    s.hexHi = 0
    s.hexHave = false
  }

  /** A dictionary's strings are never drawn; a run `'` or `"` draws opens a line first. */
  private openRun(): void {
    const s = this.c
    s.drawing = s.hint !== H_NONE && s.ret !== M_DICT
    if (s.drawing) {
      if (s.hint === H_QUOTE) {
        this.penX = this.lineX
        s.sep = true
      }
      s.runNonempty = false
      this.runWidth = 0n
      s.codeHave = false
      s.codeHi = 0
    }
  }

  /** The pen advances by every glyph the run held, mapped or not. */
  private closeRun(): void {
    const s = this.c
    if (s.drawing) {
      this.penX += this.runWidth * this.em()
      this.drawnTo = this.penX
    }
    s.drawing = false
    if (s.ret === M_OUT) {
      s.lastTok = T_STR
      s.shown += 1
      this.opsMove = OPS_OTHER
    }
    s.mode = s.ret
  }

  /** `scan::literal_byte`: one byte of a `(...)` string, as (byte, have one, string closed). */
  private literalByte(c: number, n1: number): [number, boolean, boolean] {
    const s = this.c
    if (s.esc === 0) {
      if (c === 92) {
        s.esc = 1
        s.oct = 0
        s.octN = 0
        return [0, false, false]
      }
      if (c === 40) {
        s.litDepth += 1
        return [c, true, false]
      }
      if (c === 41) {
        s.litDepth -= 1
        const closes = s.litDepth === 0
        return closes ? [0, false, true] : [c, true, false]
      }
      // Any other byte is itself, a NUL included: a composite font's two-byte codes are written
      // into literal strings as `(\0A\0r)`.
      return [c, true, false]
    }
    if (isOctal(c)) {
      const start = s.esc === 1
      const v = start ? c - 48 : s.oct * 8 + c - 48
      const n = start ? 1 : s.octN + 1
      s.oct = v
      s.octN = n
      if (n === 3 || !isOctal(n1)) {
        if (v >= 256) throw new PageRefused("octal escape is wider than a byte")
        s.esc = 0
        return [v, true, false]
      }
      s.esc = 2
      return [0, false, false]
    }
    s.esc = 0
    return [escapeOf(c), true, false]
  }

  /** `scan::hex_byte`: one byte of a `<...>` string. */
  private hexByte(c: number): [number, boolean, boolean] {
    const s = this.c
    if (c === 62) {
      return s.hexHave ? [(s.hexHi * 16) & 0xff, true, true] : [0, false, true]
    }
    if (!isHex(c)) return [0, false, false]
    if (s.hexHave) {
      s.hexHave = false
      return [s.hexHi * 16 + hexVal(c), true, false]
    }
    s.hexHi = hexVal(c)
    s.hexHave = true
    return [0, false, false]
  }

  /** `figures::take_digit`: the point, a decimal, or an integer digit saturated past `NUM_INT_MAX`. */
  private takeDigit(c: number): void {
    const s = this.c
    if (c === 46) s.numDot = true
    else if (isDigit(c)) {
      const v = c - 48
      if (s.numDot) {
        if (s.numFdigits < 3) {
          s.numFrac = s.numFrac * 10 + v
          s.numFdigits += 1
        }
      } else if (s.numInt <= NUM_INT_MAX) s.numInt = s.numInt * 10 + v
    }
  }

  /** `figures::close_number`: an operand where it stands alone, a kern inside a drawn array. */
  private closeNumber(): void {
    const s = this.c
    const scaled =
      s.numFdigits === 0
        ? 0
        : s.numFdigits === 1
        ? s.numFrac * 100
        : s.numFdigits === 2
        ? s.numFrac * 10
        : s.numFrac
    if (s.ret === M_OUT) {
      s.lastTok = T_OTHER
      this.opsMove = OPS_NUM
      this.opsMag = s.numInt * 1000 + scaled
      this.opsNeg = s.numNeg
    } else if (s.ret === M_ARR && s.hint !== H_NONE) {
      const k = BigInt(s.numInt) * this.em()
      this.penX += s.numNeg ? k : -k
    }
    s.mode = s.ret
  }

  /** `figures::close_operator`. */
  private closeOperator(): void {
    const s = this.c
    const op = s.accLen <= OP_MAX_LEN ? s.acc : OP_OVERLONG + BigInt(s.accLen)
    const isTj = op === OP_TJ_LOWER || op === OP_TJ_UPPER
    const isQ = op === OP_QUOTE || op === OP_DQUOTE
    const shape = op === OP_TJ_UPPER ? s.lastTok === T_ARR : s.lastTok === T_STR
    const draws = (isTj || isQ) && shape && s.shown === 1
    const want = draws ? (isTj ? H_TJ : H_QUOTE) : H_NONE
    if (this.wants === null) {
      this.collected.push(want)
    } else if (s.hint !== want) {
      throw new Error(
        `run hint ${s.hint} is not the operator's ${want} at operator ${this.opIndex}`,
      )
    }

    const signed = (i: number): bigint =>
      this.negs[i] ? -BigInt(this.mags[i]!) : BigInt(this.mags[i]!)
    const scale = BigInt(s.scaleFx)
    const px = signed(1) * TEXT_UNIT
    const py = signed(0) * TEXT_UNIT
    const sx = signed(1) * BigInt(NUM_SCALE) * scale
    const sy = signed(0) * BigInt(NUM_SCALE) * scale

    if (op === OP_TF) {
      const hit = findFont(this.table, s.lastName)
      this.leaf.fontHints[this.runIdx] = hit.slot
      if (hit.found) {
        this.font = hit.slot
        this.fontWidth = hit.width
      }
      s.sizeFx = this.mags[0]!
    } else if (op === OP_BI) {
      s.mode = M_IMG_ID
    } else if (op === OP_BT) {
      s.scaleFx = NUM_SCALE
      this.lineX = 0n
      this.lineY = 0n
      this.penX = 0n
    } else if (op === OP_TM) {
      const a = this.mags[5]!
      s.scaleFx = a === 0 ? NUM_SCALE : a
      this.lineX = px
      this.lineY = py
      this.penX = px
    } else if (op === OP_TD_LOWER || op === OP_TD_UPPER) {
      this.lineX += sx
      this.lineY += sy
      this.penX = this.lineX
    } else if (op === OP_TSTAR || (isQ && s.hint === H_NONE)) {
      this.penX = this.lineX
      s.sep = true
    }

    this.opsMove = OPS_CLEAR
    s.lastName = 0n
    s.lastTok = T_NONE
    s.shown = 0
    this.runIdx += 1
    this.opIndex += 1
    if (this.runIdx >= MAX_LEAF_RUNS) {
      throw new PageRefused("leaf closes more operators than its window can")
    }
    s.hint = this.hintFor(this.opIndex)
    this.leaf.runHints[this.runIdx] = s.hint
    if (s.mode !== M_IMG_ID) s.mode = M_OUT
    s.ret = M_OUT
  }

  /** `figures::draw_code`: the word gap a run opens with, then its bytes, and its advance. */
  private drawCode(code: number): void {
    const s = this.c
    if (this.codeIdx >= MAX_LEAF_CODES)
      throw new PageRefused("leaf draws more glyphs than its window")
    const glyph = decodeGlyph(this.table, this.font, code)
    this.leaf.glyphHints[this.codeIdx] = glyph.slot
    this.codeIdx += 1
    this.runWidth += BigInt(glyph.adv)
    if (glyph.out.length === 0) {
      this.unmapped += 1
      return
    }
    if (!s.runNonempty) {
      const d = this.penX - this.drawnTo
      const mag = d < 0n ? -d : d
      if (mag >= TWO64) throw new PageRefused("pen displacement is outside the pen's range")
      const far = this.em() * SPACE_GAP
      const gap = mag > far
      if (!gap && far - mag >= TWO64) {
        throw new PageRefused("gap threshold is outside the pen's range")
      }
      const owed = s.sep || this.lineY !== this.drawnY || gap
      const last = this.lastDrawn
      if (owed && last !== 0 && last !== 32 && !splitsAFigure(last, glyph.out[0]!)) this.put(32)
      s.sep = false
      this.drawnY = this.lineY
      s.runNonempty = true
    }
    for (const b of glyph.out) this.put(b)
  }

  private put(b: number): void {
    this.leaf.text.push(b)
    this.lastDrawn = b
  }

  /** Reset the per-leaf counters and sinks at a cut. */
  beginLeaf(): void {
    this.runIdx = 0
    this.codeIdx = 0
    this.leaf = { runHints: [this.c.hint], fontHints: [], glyphHints: [], text: [] }
  }
}

const byteAt = (content: Uint8Array, i: number): number =>
  i >= 0 && i < content.length ? content[i]! : 0

/**
 * Every byte of the stream through `walk`, then the position past its end that closes what it
 * left open. The run after the last operator has nothing to close it, so its hint is held here.
 */
function run(
  walk: Walk,
  content: Uint8Array,
  windowBytes: number,
  atCut: (offset: number) => void,
): void {
  for (let offset = 0; offset < content.length; offset += windowBytes) {
    atCut(offset)
    const end = Math.min(offset + windowBytes, content.length)
    for (let i = offset; i < end; i++) {
      walk.step(
        byteAt(content, i - 1),
        content[i]!,
        byteAt(content, i + 1),
        byteAt(content, i + 2),
        false,
      )
    }
  }
  walk.step(byteAt(content, content.length - 1), 0, 0, 0, true)
  if (walk.c.hint !== H_NONE) {
    throw new PageRefused("a run after the stream's last operator draws nothing")
  }
}

const padded = <T extends Uint8Array | Uint32Array>(into: T, values: number[]): T => {
  into.set(values)
  return into
}

/**
 * Read one page's content stream as its chain of leaves.
 *
 * `content` is every `/Contents` stream inflated and joined in order with one `\n` between them,
 * as `pdf.pageContentBytes` builds it. `windowBytes` is the circuit's `WINDOW_BYTES`; tests cut
 * narrower to reach the same seams `tests.nr` does.
 */
export function scanPage(
  content: Uint8Array,
  table: FontTable,
  windowBytes: number = WINDOW_BYTES,
): PageScan {
  if (content.length === 0) throw new PageRefused("page has no content bytes")

  const collecting = new Walk(table, null)
  run(collecting, content, windowBytes, () => collecting.beginLeaf())

  const walk = new Walk(table, collecting.collected)
  const leaves: LeafScan[] = []
  let open: { offset: number; stateIn: ScanState; fontIn: number; textOffset: number } | null = null
  let drawn = 0

  const close = () => {
    if (open === null) return
    const len = Math.min(windowBytes, content.length - open.offset)
    const window = new Uint8Array(LEAF_CONTENT_WINDOW)
    for (let i = 0; i < LEAF_CONTENT_WINDOW; i++) {
      const at = open.offset - LEAF_BACK + i
      // Own bytes past `len` are zero; the halo bytes are the stream's.
      const own = i >= LEAF_BACK && i < LEAF_BACK + WINDOW_BYTES
      window[i] = own && i - LEAF_BACK >= len ? 0 : byteAt(content, at)
    }
    const text = Uint8Array.from(walk.leaf.text)
    if (text.length > TEXT_BYTES) throw new PageRefused("leaf draws more text than TEXT_BYTES")
    leaves.push({
      index: leaves.length,
      offset: open.offset,
      len,
      last: open.offset + len === content.length,
      window,
      stateIn: open.stateIn,
      stateOut: walk.state(),
      fontIn: open.fontIn,
      fontOut: walk.font,
      runHints: padded(new Uint8Array(MAX_LEAF_RUNS), walk.leaf.runHints),
      fontHints: padded(new Uint32Array(MAX_LEAF_RUNS), walk.leaf.fontHints),
      glyphHints: padded(new Uint32Array(MAX_LEAF_CODES), walk.leaf.glyphHints),
      text,
      textOffset: open.textOffset,
      unmapped: walk.unmapped - drawn,
    })
    drawn = walk.unmapped
    open = null
  }

  run(walk, content, windowBytes, (offset) => {
    close()
    walk.beginLeaf()
    open = {
      offset,
      stateIn: walk.state(),
      fontIn: walk.font,
      textOffset: leaves.reduce((sum, leaf) => sum + leaf.text.length, 0),
    }
  })
  close()

  const total = leaves.reduce((sum, leaf) => sum + leaf.text.length, 0)
  const text = new Uint8Array(total)
  leaves.forEach((leaf) => text.set(leaf.text, leaf.textOffset))
  return { leaves, text, unmapped: walk.unmapped }
}
