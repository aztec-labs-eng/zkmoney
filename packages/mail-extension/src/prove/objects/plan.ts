/**
 * The objects walk, planned from the file: every leaf's witness and the state it starts from, so the
 * leaves prove abreast and fold.
 *
 * Reads what `pdf_objects::steps` reads, where it reads it: each generation-zero object where the
 * cross-reference the last `startxref` names puts it (a classic table with one `/Prev`, or an XRef
 * stream whose type-2 rows place objects in one object stream), and a stream framed by `stream`
 * and `endstream` at its direct `/Length`. The values the walk follows are parsed at those same offsets, so the
 * witness is the circuit's reading rather than the reader's. The glyph table and the page contents
 * are the page lane's own (`buildFontTable`, `pageContentBytes`), so the two lanes publish one
 * `fonts_commit` and the escrow's `pages_fold` folds what the page proofs reach.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { bytesToBinary } from "../../invoice/bytes"
import {
  decodePdfStream,
  nameValue,
  numberValue,
  PdfLexer,
  type PdfDocument,
  type PdfValue,
} from "../../invoice/pdfObjects"
import { parseDeflate } from "../inflate/parse"
import { PAGE_STREAM_WINDOW, pageStreamCommit } from "../inflate/claim"
import { inflateInputs, type InflateBounds, type InflateInputs } from "../inflate/witness"
import { contentCommit } from "../page/commit"
import { buildFontTable, packName, tableCommit, tableInputs, type FontTable } from "../page/font"
import { pageContentBytes, pdfPages } from "../page/pdf"
import { toField } from "../tree/field"
import { BlockTree, idleRegion, type RegionInputs } from "./blocks"
import {
  ANNOTS_MAX,
  ARR_MAX,
  BLOCK,
  CMAP_BOUNDS,
  DIFF_MAX,
  DRAW_ANNOT,
  DRAW_XOBJECT,
  DRAWS,
  FILE_MAX,
  FILE_SEED,
  FONTMAP_MAX,
  PENDING_ANNOTS,
  PENDING_MAX,
  PENDING_RESOURCE,
  REGION_BLOCKS,
  STATE_START,
  STM_BOUNDS,
  STM_HEADER_MAX,
  STM_TAG,
  VISITS,
  WINDOW,
  XINDEX_MAX,
  XOBJMAP_MAX,
  XREF_IN_OBJSTM,
  XREF_MAX,
  XREF_ROW_MAX,
  XREF_SUBSECTIONS,
  XS_BOUNDS,
  XW_MAX,
} from "./constants"
import {
  cloneState,
  emptyState,
  fileSponge,
  foldPage,
  mergeFonts,
  pushDraw,
  stateCommit,
  stateInputs,
  type ObjectsState,
  type ObjectsStream,
} from "./state"

/** A PDF the lane cannot walk, and why. */
export class ObjectsRefused extends Error {}

export type ObjectsLeafCircuit =
  | "objectsFile"
  | "objectsXref"
  | "objectsOpen"
  | "objectsVisit"
  | "objectsDraws"
  | "objectsFont"

export interface ObjectsLeaf {
  circuit: ObjectsLeafCircuit
  /** Every input but `keys_commit`, which needs the keys. */
  inputs: Record<string, unknown>
  stateIn: bigint
  stateOut: bigint
}

export interface ObjectsPlan {
  leaves: ObjectsLeaf[]
  /** The walk's last state, which the root opens. */
  last: ObjectsState
  fontsCommit: bigint
  pagesCommit: bigint
  /** The file the walk reads, absorbed as the body's base64 leaves absorb what they decode. */
  fileCommit: bigint
  /** Per page in tree order, the content state its page proofs reach. */
  contents: bigint[]
  /** One authenticated compressed stream per page, in the same page-tree order as contents. */
  streams: ObjectsStream[]
  /** Page-tree nodes and referenced resource dictionaries read by visit leaves. */
  nodes: number
  fonts: number
  /** Objects the pages draw through, each read by a `draws` step, the ones text-free forms draw through included. */
  draws: number
  /** Object-stream members the walk reads. */
  members: number
}

/** Dictionary reads a hostile tree can make the planner visit, and draw reads a chain of forms can make it take. */
const NODES_CAP = 256

/** Bytes that refuse a form XObject's content: `'`, `"`, and the pairs `BT`, `Tj`, `TJ`, wherever they fall. */
function showsText(p: Uint8Array): boolean {
  for (let i = 0; i < p.length; i++) {
    const b = p[i]!
    const n = p[i + 1] ?? 0
    if (b === 39 || b === 34) return true
    if (b === 66 && n === 84) return true
    if (b === 84 && (n === 106 || n === 74)) return true
  }
  return false
}

const SPACE = new Set([0, 9, 10, 12, 13, 32])
const WS = "[\\x00\\t\\n\\f\\r ]"

/** A run of blocks holding `[from, until)`, or a refusal naming what runs past it. */
function assertFits(from: number, until: number, blocks: number, what: string): void {
  const first = Math.floor(Math.max(0, from) / BLOCK)
  if (until > (first + blocks) * BLOCK) {
    throw new ObjectsRefused(
      `${what} runs ${until - (first + blocks) * BLOCK} bytes past the proof's region`,
    )
  }
}

/** A classic section: `xref` at `at`, `trailer` at `trailerAt`. */
interface ClassicTable {
  at: number
  trailerAt: number
  /** One past the highest object the table lists. */
  implied: number
}

/** The XRef stream object and the witness that inflates it. */
interface XrefStream {
  num: number
  stream: Stream
  inputs: InflateInputs
  /** One past `endobj`, where the final `startxref` follows. */
  end: number
}

/** What `pdf_objects::steps::xref` reads, and the document it makes reachable. */
interface XrefAuthority {
  /** Per object number: zero, a file offset, or a member tagged `XREF_IN_OBJSTM`. */
  entries: number[]
  startxref: number
  xrefAt: number
  table: ClassicTable | null
  prev: ClassicTable | null
  stream: XrefStream | null
  trailer: Map<string, PdfValue>
  document: PdfDocument
}

/** One past the `<num> 0 obj` header at `at`, as `header::object_at` reads it, or null. */
function objectHeader(text: string, at: number, num: number): number | null {
  const found = new RegExp(`^${num}${WS}0 obj(?=[\\x00\\t\\n\\f\\r <\\[])`).exec(
    text.slice(at, at + 24),
  )
  return found ? at + found[0].length : null
}

/**
 * Record one object where the cross-reference puts it. A newer section refuses a number it lists
 * twice; an older section yields to the newer.
 */
function place(
  entries: number[],
  covered: boolean[],
  num: number,
  value: number,
  newest: boolean,
  what: string,
): void {
  if (num >= XREF_MAX)
    throw new ObjectsRefused(`${what} names object ${num}; the proof holds ${XREF_MAX}`)
  if (covered[num]) {
    if (newest) throw new ObjectsRefused(`${what} lists object ${num} twice`)
    return
  }
  covered[num] = true
  entries[num] = value
}

/** A classic table at `at`: up to `XREF_SUBSECTIONS` subsections of 20-byte rows, then `trailer`. */
function readClassicTable(
  text: string,
  at: number,
  entries: number[],
  covered: boolean[],
  newest: boolean,
  what: string,
): ClassicTable {
  const head = /^xref\r?\n/.exec(text.slice(at, at + 6))
  if (!head) throw new ObjectsRefused(`${what} is not a classic xref table`)
  let pos = at + head[0].length
  let total = 0
  let implied = 0
  for (let k = 0; /^\d/.test(text.slice(pos, pos + 1)); k++) {
    if (k >= XREF_SUBSECTIONS)
      throw new ObjectsRefused(`${what} has over ${XREF_SUBSECTIONS} subsections`)
    const header = /^(\d{1,4}) (\d{1,4})\r?\n/.exec(text.slice(pos, pos + 12))
    if (!header) throw new ObjectsRefused(`${what} has a subsection header the proof cannot read`)
    const first = Number(header[1])
    const count = Number(header[2])
    if (first + count > XREF_MAX) throw new ObjectsRefused(`${what} lists objects past ${XREF_MAX}`)
    pos += header[0].length
    for (let i = 0; i < count; i++, pos += 20) {
      const num = first + i
      const row = /^(\d{10}) (\d{5}) ([nf])(?: |\r)\n$/.exec(text.slice(pos, pos + 20))
      if (!row) throw new ObjectsRefused(`xref entry ${num} is not a supported 20-byte entry`)
      const offset = Number(row[1])
      const generation = Number(row[2])
      const used = row[3] === "n"
      if (num === 0 && (used || generation !== 65535))
        throw new ObjectsRefused("xref object zero must be free")
      if (used && generation !== 0)
        throw new ObjectsRefused(`active xref object ${num} has nonzero generation`)
      if (used && (offset <= 0 || offset >= text.length))
        throw new ObjectsRefused(`active xref object ${num} is outside the file`)
      place(entries, covered, num, used ? offset : 0, newest, what)
    }
    total += count
    implied = Math.max(implied, first + count)
  }
  if (total > XREF_MAX) throw new ObjectsRefused(`${what} has over ${XREF_MAX} rows`)
  if (!/^trailer[\x00\t\n\f\r ]/.test(text.slice(pos, pos + 8)))
    throw new ObjectsRefused(`${what} is not followed by its trailer`)
  return { at, trailerAt: pos, implied }
}

/** `stream` after the dictionary ending at `end`, and `endstream` after `length` bytes. */
function frameStream(text: string, pdf: Uint8Array, end: number, length: number, what: string) {
  let i = end
  for (let k = 0; k < 2 && SPACE.has(pdf[i]!) && pdf[i] !== 0; k++) i++
  if (!text.startsWith("stream", i)) throw new ObjectsRefused(`${what} is not followed by stream`)
  i += 6
  const eol = pdf[i] === 13 && pdf[i + 1] === 10 ? 2 : pdf[i] === 10 ? 1 : 0
  if (eol === 0) throw new ObjectsRefused(`${what}'s stream keyword ends in neither LF nor CRLF`)
  const data = i + eol
  let e = data + length
  for (let k = 0; k < 2 && SPACE.has(pdf[e]!) && pdf[e] !== 0; k++) e++
  if (!text.startsWith("endstream", e)) {
    throw new ObjectsRefused(`${what}'s data is not followed by endstream at its /Length`)
  }
  return { data, afterEndstream: e + 9 }
}

/** Undo a PNG None, Sub or Up predictor over rows of `stride` bytes, tag first, as the circuit does. */
function unpredict(p: Uint8Array, stride: number): Uint8Array {
  const out = new Uint8Array(p.length)
  let filter = 0
  let left = 0
  for (let i = 0; i < p.length; i++) {
    if (i % stride === 0) {
      filter = p[i]!
      if (filter > 2) {
        throw new ObjectsRefused(
          "the cross-reference stream uses a predictor other than None, Sub or Up",
        )
      }
      out[i] = p[i]!
      left = 0
      continue
    }
    const up = i >= stride ? out[i - stride]! : 0
    const v = (p[i]! + (filter === 1 ? left : filter === 2 ? up : 0)) & 0xff
    out[i] = v
    left = v
  }
  return out
}

/** An XRef stream object at `at`: its dictionary is the trailer, its rows the entries. */
function readXrefStream(
  text: string,
  pdf: Uint8Array,
  at: number,
  entries: number[],
  covered: boolean[],
): { stream: XrefStream; trailer: Map<string, PdfValue> } {
  const what = "the cross-reference stream"
  const numbered = /^(\d+)/.exec(text.slice(at, at + 10))
  const num = numbered ? Number(numbered[1]) : -1
  const body = numbered ? objectHeader(text, at, num) : null
  if (body === null)
    throw new ObjectsRefused("startxref names neither a table nor a cross-reference stream")
  const lexer = new PdfLexer(text, pdf, body)
  const value = lexer.readValue()
  if (value?.kind !== "dict") throw new ObjectsRefused(`${what} has no dictionary`)
  if (lexer.pos - body > WINDOW.trailer) {
    throw new ObjectsRefused(
      `${what}'s dictionary is ${lexer.pos - body} bytes; the proof reads ${WINDOW.trailer}`,
    )
  }
  const dict = value.entries
  if (nameValue(dict.get("Type")) !== "XRef")
    throw new ObjectsRefused("startxref names no XRef stream")
  const length = dict.get("Length")
  if (length?.kind !== "number")
    throw new ObjectsRefused(`${what}'s /Length is not a direct number`)
  if (nameValue(dict.get("Filter")) !== "FlateDecode")
    throw new ObjectsRefused(`${what} is not one FlateDecode stream`)
  const { data, afterEndstream } = frameStream(text, pdf, lexer.pos, length.value, what)
  let end = afterEndstream
  for (let k = 0; k < 2 && SPACE.has(pdf[end]!) && pdf[end] !== 0; k++) end++
  if (!text.startsWith("endobj", end)) throw new ObjectsRefused(`${what} is not closed by endobj`)
  end += 6
  for (let k = 0; k < 2 && SPACE.has(pdf[end]!) && pdf[end] !== 0; k++) end++

  const widths = dict.get("W")
  const w = widths?.kind === "array" ? widths.items.map((v) => numberValue(v)) : null
  if (!w || w.length !== XW_MAX || w.some((v) => v === null || v < 0 || !Number.isInteger(v)))
    throw new ObjectsRefused(`${what}'s /W is not three widths`)
  const [w0, w1, w2] = w as [number, number, number]
  if (w0 > 1) throw new ObjectsRefused(`${what}'s type field is wider than one byte`)
  if (w1 > 4 || w2 > 4) throw new ObjectsRefused(`${what} has a field wider than four bytes`)
  const width = w0 + w1 + w2
  if (width === 0) throw new ObjectsRefused(`${what}'s rows are empty`)
  const parms = dict.get("DecodeParms")
  let predictor = 1
  let columns = 1
  if (parms !== undefined) {
    if (parms.kind !== "dict")
      throw new ObjectsRefused(`${what}'s /DecodeParms is not a dictionary`)
    for (const [key, v] of parms.entries) {
      const n = numberValue(v)
      if (key === "Predictor" && n !== null) predictor = n
      else if (key === "Columns" && n !== null) columns = n
      else if ((key === "Colors" && n === 1) || (key === "BitsPerComponent" && n === 8)) continue
      else
        throw new ObjectsRefused(`${what}'s /DecodeParms /${key} is outside what the proof reads`)
    }
  }
  const predicted = predictor >= 10
  if (!predicted && predictor !== 1) throw new ObjectsRefused(`${what}'s predictor is not PNG`)
  if (predicted && columns !== width)
    throw new ObjectsRefused(`${what}'s predictor columns are not its row width`)
  const stride = width + (predicted ? 1 : 0)
  if (stride > XREF_ROW_MAX)
    throw new ObjectsRefused(`${what}'s rows are wider than ${XREF_ROW_MAX} bytes`)
  const size = numberValue(dict.get("Size"))
  if (size === null) throw new ObjectsRefused(`${what} has no /Size`)
  const indexValue = dict.get("Index")
  const index =
    indexValue === undefined
      ? [0, size]
      : indexValue.kind === "array"
      ? indexValue.items.map((v) => numberValue(v))
      : null
  if (
    !index ||
    index.length % 2 !== 0 ||
    index.length > XINDEX_MAX ||
    index.some((v) => v === null || v < 0)
  ) {
    throw new ObjectsRefused(`${what}'s /Index is not up to ${XINDEX_MAX / 2} pairs`)
  }
  const pairs = index as number[]
  let total = 0
  for (let k = 0; k < pairs.length; k += 2) {
    if (pairs[k]! + pairs[k + 1]! > XREF_MAX)
      throw new ObjectsRefused(`${what} lists objects past ${XREF_MAX}`)
    total += pairs[k + 1]!
  }
  if (total > XREF_MAX) throw new ObjectsRefused(`${what} has over ${XREF_MAX} rows`)

  const raw = pdf.subarray(data, data + length.value)
  const inputs = traceOf(raw, XS_BOUNDS, what)
  const plain = Uint8Array.from(inputs.p.slice(0, inputs.p_len))
  if (total * stride > plain.length) throw new ObjectsRefused(`${what} is shorter than its index`)
  const bytes = predicted ? unpredict(plain, stride) : plain
  let r = 0
  for (let k = 0; k < pairs.length; k += 2) {
    for (let i = 0; i < pairs[k + 1]!; i++, r++) {
      const num = pairs[k]! + i
      const base = r * stride + (predicted ? 1 : 0)
      let kind = 1
      let f2 = 0
      let f3 = 0
      for (let j = 0; j < width; j++) {
        const b = bytes[base + j]!
        if (j < w0) kind = b
        else if (j < w0 + w1) f2 = f2 * 256 + b
        else f3 = f3 * 256 + b
      }
      if (kind > 2) throw new ObjectsRefused(`xref entry ${num} has an unknown type`)
      if (kind === 1 && f3 !== 0)
        throw new ObjectsRefused(`active xref object ${num} has nonzero generation`)
      if (kind === 1 && (f2 <= 0 || f2 >= text.length))
        throw new ObjectsRefused(`active xref object ${num} is outside the file`)
      if (kind === 2 && (f2 >= XREF_MAX || f3 >= 65536)) {
        throw new ObjectsRefused(
          `xref entry ${num} names an object-stream member outside supported bounds`,
        )
      }
      const entry = kind === 1 ? f2 : kind === 2 ? XREF_IN_OBJSTM + f2 * 65536 + f3 : 0
      place(entries, covered, num, entry, true, what)
    }
  }
  const stream: Stream = { at, dict, data, len: length.value }
  return { stream: { num, stream, inputs, end }, trailer: dict }
}

/** Every object the cross-reference makes reachable, parsed where it puts it. */
async function reachable(
  text: string,
  pdf: Uint8Array,
  entries: readonly number[],
): Promise<PdfDocument> {
  const objects = new Map<number, PdfValue>()
  const members = new Map<number, number[]>()
  entries.forEach((entry, num) => {
    if (entry === 0) return
    if (entry >= XREF_IN_OBJSTM) {
      const container = (entry - XREF_IN_OBJSTM) >>> 16
      members.set(container, [...(members.get(container) ?? []), num])
      return
    }
    const body = objectHeader(text, entry, num)
    if (body === null)
      throw new ObjectsRefused(`xref object ${num} does not name its generation-zero header`)
    const value = new PdfLexer(text, pdf, body).readObject()
    if (!value) throw new ObjectsRefused(`active xref object ${num} is unreadable`)
    objects.set(num, value)
  })
  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    let current = value
    for (let hops = 0; current?.kind === "ref" && hops < 32; hops++)
      current = objects.get(current.num)
    return current
  }
  const document = { objects, resolve }
  for (const [container, nums] of members) {
    const parsed = await objectStreamMembers(document, container)
    for (const num of nums) {
      const value = parsed.get(num)
      if (!value) throw new ObjectsRefused(`object stream ${container} holds no object ${num}`)
      objects.set(num, value)
    }
  }
  return document
}

/** The members an object stream holds, by number, through the reader's own decoder. */
async function objectStreamMembers(
  document: PdfDocument,
  container: number,
): Promise<Map<number, PdfValue>> {
  const stream = document.objects.get(container)
  if (stream?.kind !== "stream" || nameValue(stream.entries.get("Type")) !== "ObjStm")
    throw new ObjectsRefused(`object ${container} is not the object stream its members name`)
  const decoded = await decodePdfStream(stream, document)
  if (!decoded) throw new ObjectsRefused(`object stream ${container} does not inflate`)
  const body = bytesToBinary(decoded)
  const count = numberValue(stream.entries.get("N")) ?? 0
  const first = numberValue(stream.entries.get("First")) ?? 0
  const header = body.slice(0, first).trim().split(/\s+/).map(Number)
  const out = new Map<number, PdfValue>()
  for (let i = 0; i < count; i++) {
    const num = header[2 * i]
    const at = header[2 * i + 1]
    if (num === undefined || at === undefined) break
    const value = new PdfLexer(body, decoded, first + at).readValue()
    if (value) out.set(num, value)
  }
  return out
}

/** The cross-reference the last `startxref` names, read as the `xref` leaf reads it. */
async function xrefAuthority(pdf: Uint8Array): Promise<XrefAuthority> {
  const text = bytesToBinary(pdf)
  if (!text.startsWith("%PDF-")) throw new ObjectsRefused("the supported PDF must begin with %PDF-")
  const end = /startxref\r?\n(\d+)\r?\n%%EOF(?:\r?\n)?$/.exec(text)
  if (!end) throw new ObjectsRefused("the PDF has no supported final startxref and EOF")
  const startxref = end.index
  const xrefAt = Number(end[1])
  const entries = new Array<number>(XREF_MAX).fill(0)
  const covered = new Array<boolean>(XREF_MAX).fill(false)
  let table: ClassicTable | null = null
  let prev: ClassicTable | null = null
  let stream: XrefStream | null = null
  let trailer: Map<string, PdfValue>
  if (text.startsWith("xref", xrefAt)) {
    table = readClassicTable(text, xrefAt, entries, covered, true, "the cross-reference table")
    const lexer = new PdfLexer(text, pdf, table.trailerAt + 7)
    const value = lexer.readValue()
    if (value?.kind !== "dict" || lexer.pos - table.trailerAt - 7 > WINDOW.trailer)
      throw new ObjectsRefused(`the trailer is not a dictionary within ${WINDOW.trailer} bytes`)
    trailer = value.entries
    if (!/^[\r\n ]{0,2}$/.test(text.slice(lexer.pos, startxref)))
      throw new ObjectsRefused("trailer is not immediately followed by final startxref")
    const size = trailer.get("Size")
    if (size?.kind !== "number") throw new ObjectsRefused("the trailer has no /Size")
    const older = trailer.get("Prev")
    if (older !== undefined) {
      if (older.kind !== "number" || older.value >= xrefAt)
        throw new ObjectsRefused("the trailer's /Prev does not name an older cross-reference")
      prev = readClassicTable(
        text,
        older.value,
        entries,
        covered,
        false,
        "the older cross-reference table",
      )
    } else if (size.value !== table.implied) {
      throw new ObjectsRefused("trailer Size disagrees with xref count")
    }
  } else {
    const read = readXrefStream(text, pdf, xrefAt, entries, covered)
    stream = read.stream
    trailer = read.trailer
    if (stream.end !== startxref) {
      throw new ObjectsRefused(
        "the cross-reference stream is not immediately followed by final startxref",
      )
    }
    if (trailer.has("Prev"))
      throw new ObjectsRefused("cross-reference stream chains are unsupported")
  }
  for (const key of ["XRefStm", "Encrypt"])
    if (trailer.has(key)) throw new ObjectsRefused(`the trailer uses unsupported /${key}`)
  if (trailer.get("Root")?.kind !== "ref") throw new ObjectsRefused("the trailer names no root")
  const document = await reachable(text, pdf, entries)
  return { entries, startxref, xrefAt, table, prev, stream, trailer, document }
}

interface Loc {
  inObjstm: boolean
  at: number
}

const locInput = (loc: Loc) => ({ in_objstm: loc.inObjstm, at: loc.at })
const NOWHERE: Loc = { inObjstm: false, at: 0 }

interface Stream {
  at: number
  dict: Map<string, PdfValue>
  data: number
  len: number
}

interface ObjectStream {
  num: number
  stream: Stream
  inputs: InflateInputs
  plain: Uint8Array
  first: number
  /** The offset of each `num offset` pair in the header, by member index. */
  pairs: number[]
}

/** The empty stored block an idle inflate slot holds, in bounds every table read accepts. */
export function idleInflate(bounds: InflateBounds): InflateInputs {
  const zero = (n: number) => new Array<number>(n).fill(0)
  const c = zero(bounds.compressed)
  c.splice(0, 7, 0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff)
  return {
    c,
    start_bit: 16,
    end_byte: 7,
    p: zero(bounds.plaintext),
    p_len: 0,
    n_blocks: 1,
    blocks: Array.from({ length: bounds.blocks }, () => ({
      eob_bit: 56,
      token_count: 0,
      cl_token_count: 0,
      cl_sym: zero(bounds.codeLengthTokens),
    })),
    n_tokens: 0,
    tok_sym: zero(bounds.tokens),
    tok_dist_sym: zero(bounds.tokens),
    tok_block: zero(bounds.tokens),
  }
}

/** `pdf_text::stream::window_commit` over `bytes` padded to `width`. */
function windowCommit(tag: bigint, bytes: Uint8Array, width: number, len: number): bigint {
  const packed = [tag, BigInt(len)]
  for (let i = 0; i * 31 < width; i++) {
    let acc = 0n
    for (let j = 0; j < 31; j++) {
      const k = i * 31 + j
      acc = acc * 256n + BigInt(k < width ? bytes[k] ?? 0 : 0)
    }
    packed.push(acc)
  }
  return poseidon2Hash(packed)
}

function traceOf(bytes: Uint8Array, bounds: InflateBounds, what: string): InflateInputs {
  try {
    return inflateInputs(parseDeflate(bytes), bounds)
  } catch (error) {
    throw new ObjectsRefused(`${what}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

class Walker {
  readonly text: string
  /** The one object stream members are read from, once one is. */
  stm: ObjectStream | null = null
  members = 0

  constructor(readonly pdf: Uint8Array, private readonly entries: readonly number[]) {
    this.text = bytesToBinary(pdf)
  }

  /** The active header the cross-reference names, at its first digit; null for a member. */
  header(num: number): number | null {
    const entry = this.entries[num] ?? 0
    return entry !== 0 && entry < XREF_IN_OBJSTM ? entry : null
  }

  /** The object stream members are read from, loaded once, as `open` commits it. */
  private objectStream(num: number): ObjectStream {
    if (this.stm) {
      if (this.stm.num !== num) {
        throw new ObjectsRefused(
          `the walk reads members of object streams ${this.stm.num} and ${num}; the proof holds one`,
        )
      }
      return this.stm
    }
    const what = `object stream ${num}`
    const stream = this.stream(num, WINDOW.stmDict, what)
    if (nameValue(stream.dict.get("Type")) !== "ObjStm")
      throw new ObjectsRefused(`${what} is not one`)
    const first = stream.dict.get("First")
    const count = stream.dict.get("N")
    if (first?.kind !== "number" || count?.kind !== "number")
      throw new ObjectsRefused(`${what}'s header is not direct`)
    if (first.value > STM_HEADER_MAX) {
      throw new ObjectsRefused(
        `${what}'s header is ${first.value} bytes; the proof aligns ${STM_HEADER_MAX}`,
      )
    }
    const inputs = traceOf(
      this.pdf.subarray(stream.data, stream.data + stream.len),
      STM_BOUNDS,
      what,
    )
    const plain = Uint8Array.from(inputs.p.slice(0, inputs.p_len))
    // Pairs are digit runs before `First`, as `steps::pair_index` counts them.
    const starts: number[] = []
    for (let i = 0, digit = false; i < first.value; i++) {
      const d = plain[i]! >= 48 && plain[i]! <= 57
      if (d && !digit) starts.push(i)
      digit = d
    }
    const pairs = starts.filter((_, i) => i % 2 === 0)
    this.stm = { num, stream, inputs, plain, first: first.value, pairs }
    return this.stm
  }

  body(at: number): number {
    return this.text.indexOf(" obj", at) + 4
  }

  /** A dictionary at `pos` in `text`, and the bytes from `pos` to past its `>>`. */
  private dictAt(text: string, bytes: Uint8Array, pos: number, what: string, window: number) {
    const { value, end } = this.valueAt(text, bytes, pos, what, window, "dict")
    return { entries: value.entries, end }
  }

  /** The dictionary or array at `pos` in `text`, and the offset past its close. */
  private valueAt<K extends "dict" | "array">(
    text: string,
    bytes: Uint8Array,
    pos: number,
    what: string,
    window: number,
    kind: K,
  ): { value: Extract<PdfValue, { kind: K }>; end: number } {
    const lexer = new PdfLexer(text, bytes, pos)
    const value = lexer.readValue()
    if (value?.kind !== kind) {
      throw new ObjectsRefused(`${what} is not ${kind === "dict" ? "a dictionary" : "an array"}`)
    }
    if (lexer.pos - pos > window) {
      throw new ObjectsRefused(`${what} is ${lexer.pos - pos} bytes; the proof reads ${window}`)
    }
    const syntax = text.slice(pos, lexer.pos)
    if (/\/[^\s()[\]<>/%]*#/.test(syntax))
      throw new ObjectsRefused(`${what} contains an escaped PDF name`)
    if (/\b\d+\s+[1-9]\d*\s+R\b/.test(syntax))
      throw new ObjectsRefused(`${what} contains a nonzero-generation reference`)
    return { value: value as Extract<PdfValue, { kind: K }>, end: lexer.pos }
  }

  /** A stream object in the file, framed as `header::stream_data_at` and `endstream_at` frame it. */
  stream(num: number, window: number, what: string): Stream {
    const at = this.header(num)
    if (at === null) throw new ObjectsRefused(`${what} (object ${num}) has no header in the file`)
    const { entries, end } = this.dictAt(this.text, this.pdf, this.body(at), what, window)
    const length = entries.get("Length")
    if (length?.kind !== "number")
      throw new ObjectsRefused(`${what}'s /Length is not a direct number`)
    if (nameValue(entries.get("Filter")) !== "FlateDecode") {
      throw new ObjectsRefused(`${what} is not one FlateDecode stream`)
    }
    if (entries.has("DecodeParms"))
      throw new ObjectsRefused(`${what} uses unsupported /DecodeParms`)
    let i = end
    for (let k = 0; k < 2 && SPACE.has(this.pdf[i]!) && this.pdf[i] !== 0; k++) i++
    if (!this.text.startsWith("stream", i))
      throw new ObjectsRefused(`${what} is not followed by stream`)
    i += 6
    const eol = this.pdf[i] === 13 && this.pdf[i + 1] === 10 ? 2 : this.pdf[i] === 10 ? 1 : 0
    if (eol === 0) throw new ObjectsRefused(`${what}'s stream keyword ends in neither LF nor CRLF`)
    const data = i + eol
    let e = data + length.value
    for (let k = 0; k < 2 && SPACE.has(this.pdf[e]!) && this.pdf[e] !== 0; k++) e++
    if (!this.text.startsWith("endstream", e)) {
      throw new ObjectsRefused(`${what}'s data is not followed by endstream at its /Length`)
    }
    return { at, dict: entries, data, len: length.value }
  }

  /** Where the cross-reference puts object `num`: its header, or its pair in the object stream. */
  locate(num: number, what: string): Loc {
    const entry = this.entries[num] ?? 0
    if (entry === 0)
      throw new ObjectsRefused(`${what} (object ${num}) is not in the file's active xref table`)
    if (entry < XREF_IN_OBJSTM) return { inObjstm: false, at: entry }
    const stm = this.objectStream((entry - XREF_IN_OBJSTM) >>> 16)
    const index = entry & 0xffff
    const at = stm.pairs[index]
    const pair =
      at === undefined ? null : /^(\d+) (\d+)/.exec(bytesToBinary(stm.plain).slice(at, at + 24))
    if (!pair || Number(pair[1]) !== num) {
      throw new ObjectsRefused(
        `${what} (object ${num}) is not pair ${index} of object stream ${stm.num}`,
      )
    }
    this.members++
    return { inObjstm: true, at }
  }

  /** The dictionary at `loc`. */
  dict(loc: Loc, window: number, what: string): Map<string, PdfValue> {
    return this.at(loc, window, what, "dict").entries
  }

  /** The array object at `loc`. */
  array(loc: Loc, window: number, what: string): PdfValue[] {
    return this.at(loc, window, what, "array").items
  }

  private at<K extends "dict" | "array">(loc: Loc, window: number, what: string, kind: K) {
    if (!loc.inObjstm)
      return this.valueAt(this.text, this.pdf, this.body(loc.at), what, window, kind).value
    const s = this.stm!
    const text = bytesToBinary(s.plain)
    const m = /^(\d+) (\d+)/.exec(text.slice(loc.at))!
    return this.valueAt(text, s.plain, s.first + Number(m[2]), what, window, kind).value
  }
}

const ref = (value: PdfValue | undefined, what: string): number => {
  if (value?.kind !== "ref") throw new ObjectsRefused(`${what} is not a reference`)
  return value.num
}

interface VisitPlan {
  loc: Loc
  stream: Stream | null
  content: bigint
}

export async function planObjects(pdf: Uint8Array): Promise<ObjectsPlan> {
  if (pdf.length > FILE_MAX) {
    throw new ObjectsRefused(`the PDF is ${pdf.length} bytes; the objects proof hashes ${FILE_MAX}`)
  }
  const authority = await xrefAuthority(pdf)
  const document = authority.document
  const w = new Walker(pdf, authority.entries)

  // ------------------------------------------------------------------ xref
  const base = 0
  const startxref = authority.startxref
  if (pdf.length - Math.floor(startxref / BLOCK) * BLOCK > REGION_BLOCKS.tail * BLOCK) {
    throw new ObjectsRefused("the last startxref is not within a block of the file's end")
  }
  const xrefAt = authority.xrefAt
  const table = authority.table
  const prev = authority.prev
  const xs = authority.stream
  const xrefEnd = table ? table.trailerAt + 8 : xs!.end
  assertFits(xrefAt - 1, xrefEnd, REGION_BLOCKS.xref, "the cross-reference")
  if (prev) assertFits(prev.at, prev.trailerAt + 8, REGION_BLOCKS.prev, "the older cross-reference")
  const rootNum = ref(authority.trailer.get("Root"), "the trailer's /Root")
  const catalogLoc = w.locate(rootNum, "the catalog")
  const catalog = w.dict(catalogLoc, WINDOW.catalog, "the catalog")
  if (nameValue(catalog.get("Type")) !== "Catalog")
    throw new ObjectsRefused("/Root is not the catalog")
  const pagesRoot = pendingRef(catalog.get("Pages"), "the catalog's /Pages")

  // ------------------------------------------------------------------ the page tree
  const fontTable = await pageTable(document)
  const fontsCommit = tableCommit(fontTable)
  const walk = emptyState()
  walk.pending = [{ num: pagesRoot, res: false }]
  const visits: VisitPlan[] = []
  const draws: DrawPlan[] = []
  const contents: bigint[] = []
  const streams: ObjectsStream[] = []
  while (walk.pending.length > 0) {
    if (visits.length >= NODES_CAP)
      throw new ObjectsRefused(`the objects walk has over ${NODES_CAP} dictionary reads`)
    const top = walk.pending.pop()!
    const { resource, annots, num } = pendingKind(top.num)
    const inherited = top.res
    const what = resource
      ? `resources object ${num}`
      : annots
      ? `annotation array ${num}`
      : `page-tree node ${num}`
    const loc = w.locate(num, what)
    if (annots) {
      const drawn = located(w, num, annotEntries(num, w.array(loc, WINDOW.node, what)))
      stackDraws(walk, drawn)
      draws.push(...drawn)
      visits.push({ loc, stream: null, content: 0n })
      continue
    }
    const node = w.dict(loc, WINDOW.node, what)
    const resources: PdfValue | undefined = resource
      ? { kind: "dict", entries: node }
      : node.get("Resources")
    if (resources && resources.kind !== "dict" && resources.kind !== "ref") {
      throw new ObjectsRefused(`node ${num}'s /Resources is neither a dictionary nor a reference`)
    }
    const own = resources !== undefined
    // A tiling pattern's own content stream draws text no lane reads, and telling it from a shading
    // pattern costs a read the corpus never needs, so any pattern is refused. What a page draws
    // through an `/XObject` or an annotation is read by a `draws` step instead.
    if (resources?.kind === "dict" && resources.entries.has("Pattern")) {
      throw new ObjectsRefused(`node ${num}'s resources name a /Pattern, which no lane reads`)
    }
    const drawn = located(w, num, drawEntries(num, resource ? new Map() : node, resources))
    stackDraws(walk, drawn)
    draws.push(...drawn)
    const fonts = resources?.kind === "dict" ? resources.entries.get("Font") : undefined
    if (fonts && fonts.kind !== "dict")
      throw new ObjectsRefused(`node ${num}'s /Font map is not inline`)
    if (fonts?.kind === "dict" && fonts.entries.size > FONTMAP_MAX) {
      throw new ObjectsRefused(
        `node ${num} names ${fonts.entries.size} fonts; the proof reads ${FONTMAP_MAX}`,
      )
    }
    if (fonts?.kind === "dict") {
      mergeFonts(
        walk,
        [...fonts.entries].map(([name, value]) => ({
          name: packName(name),
          num: ref(value, `font /${name}`),
        })),
      )
    }
    if (resource) {
      visits.push({ loc, stream: null, content: 0n })
      continue
    }
    const kids = node.get("Kids")
    if (kids?.kind === "array") {
      if (nameValue(node.get("Type")) !== "Pages")
        throw new ObjectsRefused(`node ${num} is not /Pages`)
      if (kids.items.length > ARR_MAX) {
        throw new ObjectsRefused(
          `node ${num} has ${kids.items.length} kids; the proof reads ${ARR_MAX}`,
        )
      }
      for (const kid of [...kids.items].reverse()) {
        walk.pending.push({ num: pendingRef(kid, `a kid of node ${num}`), res: own || inherited })
      }
      pushResources(walk, resources)
      pushAnnots(walk, node)
      if (walk.pending.length > PENDING_MAX) {
        throw new ObjectsRefused(`the page tree keeps over ${PENDING_MAX} nodes pending`)
      }
      visits.push({ loc, stream: null, content: 0n })
      continue
    }
    if (kids !== undefined) throw new ObjectsRefused(`node ${num}'s /Kids is not an array`)
    if (nameValue(node.get("Type")) !== "Page")
      throw new ObjectsRefused(`page-tree leaf ${num} is not a /Page`)
    if (!own && !inherited)
      throw new ObjectsRefused(`page ${num} has no /Resources to name fonts from`)
    const stream = w.stream(
      ref(node.get("Contents"), `page ${num}'s /Contents`),
      WINDOW.stream,
      `page ${num}'s content`,
    )
    if (stream.len > PAGE_STREAM_WINDOW)
      throw new ObjectsRefused(`page ${num}'s content stream exceeds PAGE_STREAM_WINDOW`)
    assertFits(
      stream.at - 1,
      stream.at + (stream.data - stream.at),
      REGION_BLOCKS.streamHead,
      `page ${num}'s content header`,
    )
    const page = document.objects.get(num)
    const bytes = page ? await pageContentBytes(document, page) : null
    if (!bytes) throw new ObjectsRefused(`page ${num}'s content does not inflate`)
    const content = contentCommit(bytes)
    const authenticated = {
      compressedCommit: pageStreamCommit(
        pdf.subarray(stream.data, stream.data + stream.len),
        stream.len,
      ),
      compressedOffset: stream.data,
      compressedLen: stream.len,
    }
    streams.push(authenticated)
    walk.pagesAcc = foldPage(walk.pagesAcc, content, fontsCommit, authenticated)
    walk.pageCount++
    contents.push(content)
    pushResources(walk, resources)
    pushAnnots(walk, node)
    visits.push({ loc, stream, content })
  }
  if (contents.length === 0) throw new ObjectsRefused("the page tree has no page")

  // ------------------------------------------------------------------ the table against the walk
  const listed = walk.fonts.map((f) => f.name)
  if (
    fontTable.fonts.length !== listed.length ||
    fontTable.fonts.some((f) => !listed.includes(f.name))
  ) {
    throw new ObjectsRefused(
      `the page tree names ${listed.length} fonts and the page proofs read ${fontTable.fonts.length}`,
    )
  }

  // ------------------------------------------------------------------ leaves
  const tree = new BlockTree(pdf)
  const stm = w.stm
  const stmP = new Uint8Array(STM_BOUNDS.plaintext)
  let stmInflate = idleInflate(STM_BOUNDS)
  if (stm) {
    stmInflate = stm.inputs
    stmP.set(stm.plain)
    assertFits(
      stm.stream.at - 1,
      stm.stream.data + stm.stream.len + 12,
      REGION_BLOCKS.stm,
      `object stream ${stm.num}`,
    )
  }
  const stmBytes = Array.from(stmP)

  const hashed = emptyState()
  hashed.fileRoot = tree.root
  hashed.fileLen = pdf.length
  hashed.fileSponge = fileSponge(pdf, FILE_SEED)

  const xrefd = cloneState(hashed)
  xrefd.xrefOffsets = authority.entries
  xrefd.rootNum = rootNum

  const opened = cloneState(xrefd)
  if (stm) {
    opened.stmCommit = windowCommit(STM_TAG, stmP, STM_BOUNDS.plaintext, stm.plain.length)
    opened.stmLen = stm.plain.length
    opened.stmFirst = stm.first
    opened.stmNum = stm.num
  }
  opened.fontsCommit = fontsCommit
  opened.tableFonts = fontTable.fonts.length
  opened.tableRows = fontTable.rows.length
  opened.pending = [{ num: pagesRoot, res: false }]

  const bytes = new Array<number>(FILE_MAX).fill(0)
  pdf.forEach((b, i) => (bytes[i] = b))
  const leaves: ObjectsLeaf[] = [
    {
      circuit: "objectsFile",
      inputs: { bytes, len: pdf.length },
      stateIn: STATE_START,
      stateOut: stateCommit(hashed),
    },
    {
      circuit: "objectsXref",
      inputs: {
        state: stateInputs(hashed),
        at: {
          base,
          startxref_at: startxref,
          xref_is_stream: xs !== null,
          xref_obj: xs?.num ?? 0,
          trailer_at: table?.trailerAt ?? 0,
          prev_at: prev?.at ?? 0,
        },
        regions: {
          head: tree.region(base, REGION_BLOCKS.head),
          tail: tree.region(startxref, REGION_BLOCKS.tail),
          xref: tree.region(xrefAt - 1, REGION_BLOCKS.xref),
          trailer: table
            ? tree.region(table.trailerAt, REGION_BLOCKS.trailer)
            : idleRegion(REGION_BLOCKS.trailer),
          prev: prev ? tree.region(prev.at, REGION_BLOCKS.prev) : idleRegion(REGION_BLOCKS.prev),
        },
        xs: xs?.inputs ?? idleInflate(XS_BOUNDS),
      },
      stateIn: stateCommit(hashed),
      stateOut: stateCommit(xrefd),
    },
    {
      circuit: "objectsOpen",
      inputs: {
        state: stateInputs(xrefd),
        at: {
          catalog: locInput(catalogLoc),
          stm_used: stm !== null,
          stm_at: stm?.stream.at ?? 0,
          stm_num: stm?.num ?? 0,
        },
        regions: {
          catalog: catalogLoc.inObjstm
            ? idleRegion(REGION_BLOCKS.catalog)
            : tree.region(catalogLoc.at - 1, REGION_BLOCKS.catalog),
          stm: stm
            ? tree.region(stm.stream.at - 1, REGION_BLOCKS.stm)
            : idleRegion(REGION_BLOCKS.stm),
        },
        stm: stmInflate,
        table: tableInputs(fontTable),
      },
      stateIn: stateCommit(xrefd),
      stateOut: stateCommit(opened),
    },
  ]

  // Visits, `VISITS` a leaf, replayed on the state so each leaf starts where the last left off.
  let state = cloneState(opened)
  const idleVisit = {
    at: { live: false, node: locInput(NOWHERE), stream_at: 0, content_commit: toField(0) },
    regions: {
      node: idleRegion(REGION_BLOCKS.node),
      head: idleRegion(REGION_BLOCKS.streamHead),
      tail: idleRegion(REGION_BLOCKS.streamTail),
      content: idleRegion(REGION_BLOCKS.streamContent),
    },
  }
  for (let from = 0; from < visits.length; from += VISITS) {
    const before = cloneState(state)
    const slots = visits.slice(from, from + VISITS).map((v) => {
      const top = state.pending.pop()!
      const { resource, annots, num } = pendingKind(top.num)
      if (annots) {
        stackDraws(state, annotEntries(num, w.array(v.loc, WINDOW.node, `object ${num}`)))
        return visitSlot(tree, v)
      }
      const node = w.dict(v.loc, WINDOW.node, `object ${num}`)
      const resources: PdfValue | undefined = resource
        ? { kind: "dict", entries: node }
        : node.get("Resources")
      const fonts = resources?.kind === "dict" ? resources.entries.get("Font") : undefined
      if (fonts?.kind === "dict") {
        mergeFonts(
          state,
          [...fonts.entries].map(([name, value]) => ({
            name: packName(name),
            num: ref(value, name),
          })),
        )
      }
      stackDraws(state, drawEntries(num, resource ? new Map() : node, resources))
      const kids = node.get("Kids")
      if (!resource && kids?.kind === "array") {
        for (const kid of [...kids.items].reverse()) {
          state.pending.push({
            num: pendingRef(kid, "kid"),
            res: resources !== undefined || top.res,
          })
        }
      } else if (!resource) {
        state.pagesAcc = foldPage(state.pagesAcc, v.content, fontsCommit, streams[state.pageCount]!)
        state.pageCount++
      }
      if (!resource) {
        pushResources(state, resources)
        pushAnnots(state, node)
      }
      return visitSlot(tree, v)
    })
    while (slots.length < VISITS) slots.push(idleVisit)
    leaves.push({
      circuit: "objectsVisit",
      inputs: {
        state: stateInputs(before),
        stm: stmBytes,
        at: slots.map((s) => s.at),
        regions: slots.map((s) => s.regions),
      },
      stateIn: stateCommit(before),
      stateOut: stateCommit(state),
    })
  }

  // One `draws` leaf per batch of up to `DRAWS` objects off the top of the stack the visits built.
  // A form XObject is read in the first slot alone, so a batch starts at every form; a text-free
  // form's own XObjects go onto the stack for the leaves after it.
  const idleDraw = {
    at: { live: false, num: 0, kind: DRAW_XOBJECT, at: locInput(NOWHERE) },
    regions: { object: idleRegion(REGION_BLOCKS.object) },
  }
  const stack = [...draws]
  let reads = 0
  while (stack.length > 0) {
    let from = Math.max(0, stack.length - DRAWS)
    const forms = stack.slice(from).map((entry) => formOf(w, entry))
    for (let j = forms.length - 1; j > 0; j--) {
      if (forms[j]) {
        from += j
        forms.splice(0, j)
        break
      }
    }
    const batch = stack.splice(from)
    const form = forms[0]
    for (const [i, entry] of batch.entries()) {
      if (i > 0) w.dict(entry.loc, WINDOW.draw, `object ${entry.num}, which a page draws through`)
    }
    reads += batch.length
    if (reads > NODES_CAP) {
      throw new ObjectsRefused(`the objects walk has over ${NODES_CAP} draw reads`)
    }
    const before = cloneState(state)
    let prev = 0n
    for (const entry of stack) prev = pushDraw(prev, entry.num, entry.kind)
    state.drawsAcc = prev
    state.drawsCount -= batch.length
    if (form) {
      const nested = located(w, batch[0]!.num, form.nested)
      stackDraws(state, nested)
      stack.push(...nested)
    }
    const slots = batch.map((entry) => ({
      at: { live: true, num: entry.num, kind: entry.kind, at: locInput(entry.loc) },
      regions: {
        object: entry.loc.inObjstm
          ? idleRegion(REGION_BLOCKS.object)
          : tree.region(entry.loc.at - 1, REGION_BLOCKS.object),
      },
    }))
    while (slots.length < DRAWS) slots.push(idleDraw)
    leaves.push({
      circuit: "objectsDraws",
      inputs: {
        state: stateInputs(before),
        stm: stmBytes,
        prev: toField(prev),
        at: slots.map((s) => s.at),
        regions: slots.map((s) => s.regions),
        form: form?.inputs ?? idleInflate(STM_BOUNDS),
      },
      stateIn: stateCommit(before),
      stateOut: stateCommit(state),
    })
  }

  // One font leaf per table slot, in slot order.
  for (const [slot, def] of fontTable.fonts.entries()) {
    const before = cloneState(state)
    const index = state.fonts.findIndex((f) => f.name === def.name)
    const num = state.fonts[index]!.num
    const what = `font ${num}`
    const loc = w.locate(num, what)
    const font = w.dict(loc, WINDOW.font, what)
    if (nameValue(font.get("Subtype")) === "Type3")
      throw new ObjectsRefused(`${what} uses unsupported Type3 painting`)
    const encoding = font.get("Encoding")
    const encLoc =
      encoding?.kind === "ref" ? w.locate(encoding.num, `${what}'s /Encoding`) : NOWHERE
    const encDict =
      encoding?.kind === "ref" ? w.dict(encLoc, WINDOW.enc, `${what}'s /Encoding`) : undefined
    const differences = (
      encDict ?? (encoding?.kind === "dict" ? encoding.entries : undefined)
    )?.get("Differences")
    const names =
      differences?.kind === "array" ? differences.items.filter((v) => v.kind === "name").length : 0
    if (names > DIFF_MAX)
      throw new ObjectsRefused(
        `${what}'s /Differences names ${names} glyphs; the proof reads ${DIFF_MAX}`,
      )
    const toUnicode = font.get("ToUnicode")
    let cmap = idleInflate(CMAP_BOUNDS)
    let cmapRegion = idleRegion(REGION_BLOCKS.cmap)
    let cmapAt = 0
    if (toUnicode) {
      const s = w.stream(
        ref(toUnicode, `${what}'s /ToUnicode`),
        WINDOW.stream,
        `${what}'s /ToUnicode`,
      )
      assertFits(s.at - 1, s.data + s.len + 12, REGION_BLOCKS.cmap, `${what}'s /ToUnicode`)
      cmap = traceOf(pdf.subarray(s.data, s.data + s.len), CMAP_BOUNDS, `${what}'s /ToUnicode`)
      cmapRegion = tree.region(s.at - 1, REGION_BLOCKS.cmap)
      cmapAt = s.at
    }
    state.fontsDone++
    state.rowsEnd = fontTable.rows.filter((r) => r.key < BigInt(slot + 1) * 65536n).length
    leaves.push({
      circuit: "objectsFont",
      inputs: {
        state: stateInputs(before),
        stm: stmBytes,
        table: tableInputs(fontTable),
        at: { listed: index, font: locInput(loc), enc: locInput(encLoc), cmap_at: cmapAt },
        regions: {
          font: loc.inObjstm
            ? idleRegion(REGION_BLOCKS.font)
            : tree.region(loc.at - 1, REGION_BLOCKS.font),
          enc:
            encoding?.kind === "ref" && !encLoc.inObjstm
              ? tree.region(encLoc.at - 1, REGION_BLOCKS.enc)
              : idleRegion(REGION_BLOCKS.enc),
          cmap: cmapRegion,
        },
        cmap,
      },
      stateIn: stateCommit(before),
      stateOut: stateCommit(state),
    })
  }

  return {
    leaves,
    last: state,
    fontsCommit,
    pagesCommit: state.pagesAcc,
    fileCommit: hashed.fileSponge,
    contents,
    streams,
    nodes: visits.length,
    fonts: fontTable.fonts.length,
    draws: reads,
    members: w.members,
  }
}

interface DrawPlan {
  num: number
  kind: number
  loc: Loc
}

/** A text-free form XObject: the witness that inflates its stream, and the XObjects it draws through. */
interface FormPlan {
  inputs: InflateInputs
  nested: { num: number; kind: number }[]
}

/**
 * The form XObject a draw entry is, or null for an image or an annotation. A form is admitted when
 * its stream is one Flate stream within the object-stream inflate bounds and its content shows no
 * text, by the byte rule `steps::form_content` applies; its own `/XObject` map is what a later
 * `draws` step reads, so a form drawn inside it is held to the same rule.
 */
function formOf(w: Walker, entry: DrawPlan): FormPlan | null {
  if (entry.kind !== DRAW_XOBJECT) return null
  const what = `form XObject ${entry.num}`
  const dict = w.dict(entry.loc, WINDOW.form, `object ${entry.num}, which a page draws through`)
  if (nameValue(dict.get("Subtype")) !== "Form") return null
  if (entry.loc.inObjstm) {
    throw new ObjectsRefused(`${what} is an object-stream member, which no stream is`)
  }
  const stream = w.stream(entry.num, WINDOW.form, what)
  if (stream.len > STM_BOUNDS.compressed) {
    throw new ObjectsRefused(
      `${what} is ${stream.len} compressed bytes; the proof inflates ${STM_BOUNDS.compressed}`,
    )
  }
  assertFits(stream.at - 1, stream.data + stream.len + 12, REGION_BLOCKS.object, what)
  const inputs = traceOf(w.pdf.subarray(stream.data, stream.data + stream.len), STM_BOUNDS, what)
  if (showsText(Uint8Array.from(inputs.p.slice(0, inputs.p_len)))) {
    throw new ObjectsRefused(`${what} shows text, which no lane reads`)
  }
  const resources = stream.dict.get("Resources")
  if (resources !== undefined && resources.kind !== "dict") {
    throw new ObjectsRefused(`${what}'s /Resources is not an inline dictionary`)
  }
  if (resources?.entries.has("Pattern")) {
    throw new ObjectsRefused(`${what}'s resources name a /Pattern, which no lane reads`)
  }
  return { inputs, nested: drawEntries(entry.num, new Map(), resources) }
}

/** One visit's witness: the object read and, for a page, its content stream. */
function visitSlot(tree: BlockTree, v: VisitPlan) {
  const s = v.stream
  return {
    at: {
      live: true,
      node: locInput(v.loc),
      stream_at: s?.at ?? 0,
      content_commit: toField(v.content),
    },
    regions: {
      node: v.loc.inObjstm
        ? idleRegion(REGION_BLOCKS.node)
        : tree.region(v.loc.at - 1, REGION_BLOCKS.node),
      head: s
        ? tree.region(s.at - 1, REGION_BLOCKS.streamHead)
        : idleRegion(REGION_BLOCKS.streamHead),
      tail: s
        ? tree.region(s.data + s.len, REGION_BLOCKS.streamTail)
        : idleRegion(REGION_BLOCKS.streamTail),
      content: s
        ? tree.region(s.data, REGION_BLOCKS.streamContent)
        : idleRegion(REGION_BLOCKS.streamContent),
    },
  }
}

/** What a pending entry's tag says it is, and the object number under the tag. */
function pendingKind(tagged: number): { resource: boolean; annots: boolean; num: number } {
  const resource = tagged >= PENDING_RESOURCE
  return { resource, annots: !resource && tagged >= PENDING_ANNOTS, num: tagged % PENDING_ANNOTS }
}

function pendingRef(value: PdfValue | undefined, what: string): number {
  const num = ref(value, what)
  if (num >= PENDING_ANNOTS) throw new ObjectsRefused(`${what}'s object number is too large`)
  return num
}

function pushPending(state: ObjectsState, tagged: number): void {
  if (state.pending.length >= PENDING_MAX)
    throw new ObjectsRefused(`the page tree keeps over ${PENDING_MAX} nodes pending`)
  state.pending.push({ num: tagged, res: false })
}

function pushResources(state: ObjectsState, resources: PdfValue | undefined): void {
  if (resources?.kind !== "ref") return
  pushPending(state, PENDING_RESOURCE + pendingRef(resources, "/Resources"))
}

/** A node's `/Annots` named by reference: the array is read by a later visit. */
function pushAnnots(state: ObjectsState, node: Map<string, PdfValue>): void {
  const annots = node.get("Annots")
  if (annots?.kind !== "ref") return
  pushPending(state, PENDING_ANNOTS + pendingRef(annots, "/Annots"))
}

function stackDraws(state: ObjectsState, entries: readonly { num: number; kind: number }[]): void {
  for (const entry of entries) {
    state.drawsAcc = pushDraw(state.drawsAcc, entry.num, entry.kind)
    state.drawsCount += 1
  }
}

function located(
  w: Walker,
  num: number,
  entries: readonly { num: number; kind: number }[],
): DrawPlan[] {
  return entries.map((entry) => ({
    ...entry,
    loc: w.locate(entry.num, `object ${entry.num}, which node ${num} draws through`),
  }))
}

/** The annotations an `/Annots` array carries, each one `draws` read. */
function annotEntries(num: number, items: readonly PdfValue[]): { num: number; kind: number }[] {
  if (items.length > ANNOTS_MAX) {
    throw new ObjectsRefused(
      `node ${num} carries ${items.length} annotations; the proof reads ${ANNOTS_MAX}`,
    )
  }
  return items.map((item) => ({ num: ref(item, "an annotation"), kind: DRAW_ANNOT }))
}

/**
 * What a node or a form draws through: every `/XObject` its resources name and every annotation it
 * carries inline. A `draws` step reads each and refuses an annotation with an appearance stream or
 * a form XObject that shows text; an image, a bare annotation and a text-free form cost only the
 * read. An `/Annots` array named by reference is read by the visit `pushAnnots` schedules.
 */
function drawEntries(
  num: number,
  node: Map<string, PdfValue>,
  resources: PdfValue | undefined,
): { num: number; kind: number }[] {
  const out: { num: number; kind: number }[] = []
  const xobjects = resources?.kind === "dict" ? resources.entries.get("XObject") : undefined
  if (xobjects && xobjects.kind !== "dict") {
    throw new ObjectsRefused(`node ${num}'s /XObject map is not inline`)
  }
  if (xobjects?.kind === "dict") {
    if (xobjects.entries.size > XOBJMAP_MAX) {
      throw new ObjectsRefused(
        `node ${num} names ${xobjects.entries.size} XObjects; the proof reads ${XOBJMAP_MAX}`,
      )
    }
    for (const [name, value] of xobjects.entries) {
      out.push({ num: ref(value, `XObject /${name}`), kind: DRAW_XOBJECT })
    }
  }
  const annots = node.get("Annots")
  if (annots !== undefined && annots.kind !== "array" && annots.kind !== "ref") {
    throw new ObjectsRefused(`node ${num}'s /Annots is neither an array nor a reference`)
  }
  if (annots?.kind === "array") out.push(...annotEntries(num, annots.items))
  return out
}

/**
 * The one table the page proofs read every page under: each page's `buildFontTable`, which have to
 * be one table for the escrow's `fonts_commit` seam to close on every root.
 */
async function pageTable(document: PdfDocument): Promise<FontTable> {
  const pages = pdfPages(document)
  if (pages.length === 0) throw new ObjectsRefused("the reader finds no page")
  const tables = await Promise.all(pages.map((page) => buildFontTable(document, page)))
  const first = tableCommit(tables[0]!)
  if (tables.some((t) => tableCommit(t) !== first)) {
    throw new ObjectsRefused("the pages are read under different font tables; the proof holds one")
  }
  return tables[0]!
}
