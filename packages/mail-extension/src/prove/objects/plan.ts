/**
 * The objects walk, planned from the file: every leaf's witness and the state it starts from, so the
 * leaves prove abreast and fold.
 *
 * Reads what `pdf_objects::steps` reads, where it reads it: each generation-zero object at its
 * active classic-xref offset, and a stream framed by `stream` and `endstream` at its direct
 * `/Length`. The values the walk follows are parsed at those same offsets, so the
 * witness is the circuit's reading rather than the reader's. The glyph table and the page contents
 * are the page lane's own (`buildFontTable`, `pageContentBytes`), so the two lanes publish one
 * `fonts_commit` and the escrow's `pages_fold` folds what the page proofs reach.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { bytesToBinary } from "../../invoice/bytes"
import { nameValue, PdfLexer, type PdfDocument, type PdfValue } from "../../invoice/pdfObjects"
import { parseDeflate } from "../inflate/parse"
import { decodedCommit, STREAM_WINDOW } from "../inflate/claim"
import type { InflateTrace } from "../inflate/trace"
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
  PENDING_MAX,
  PENDING_RESOURCE,
  REGION_BLOCKS,
  STATE_START,
  STM_BOUNDS,
  STM_HEADER_MAX,
  STM_TAG,
  VISITS,
  WINDOW,
  XOBJMAP_MAX,
  XREF_MAX,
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
  /** Objects the pages draw through, each read by a `draws` step. */
  draws: number
  /** Object-stream members the walk reads. */
  members: number
}

/** Dictionary reads a hostile tree can make the planner visit. */
const NODES_CAP = 256

const SPACE = new Set([0, 9, 10, 12, 13, 32])
const WS = "[\\x00\\t\\n\\f\\r ]"

/** Read only the active classic-xref definitions; a later/embedded header never overrides them. */
function classicXref(pdf: Uint8Array): { offsets: number[]; document: PdfDocument } {
  const text = bytesToBinary(pdf)
  if (!text.startsWith("%PDF-")) throw new ObjectsRefused("the supported PDF must begin with %PDF-")
  const end = /startxref\r?\n(\d+)\r?\n%%EOF(?:\r?\n)?$/.exec(text)
  if (!end) throw new ObjectsRefused("the PDF has no supported final startxref and EOF")
  const at = Number(end[1])
  const header = /^xref\r?\n0 (\d{1,3})\r?\n/.exec(text.slice(at))
  if (!header)
    throw new ObjectsRefused("the proof requires one classic xref subsection beginning at zero")
  const count = Number(header[1])
  if (count < 2 || count > XREF_MAX)
    throw new ObjectsRefused(`xref object count exceeds ${XREF_MAX}`)
  const rows = at + header[0].length
  const offsets = new Array<number>(count).fill(0)
  const objects = new Map<number, PdfValue>()
  for (let num = 0; num < count; num++) {
    const row = /^(\d{10}) (\d{5}) ([nf])(?: |\r)\n$/.exec(
      text.slice(rows + num * 20, rows + (num + 1) * 20),
    )
    if (!row) throw new ObjectsRefused(`xref entry ${num} is not a supported 20-byte entry`)
    const offset = Number(row[1])
    const generation = Number(row[2])
    if (num === 0 && (row[3] !== "f" || generation !== 65535))
      throw new ObjectsRefused("xref object zero must be free")
    if (row[3] === "f") continue
    if (generation !== 0)
      throw new ObjectsRefused(`active xref object ${num} has nonzero generation`)
    if (offset <= 0 || offset >= at)
      throw new ObjectsRefused(`active xref object ${num} is outside the object section`)
    const objectHeader = new RegExp(`^${num}${WS}0 obj(?=[\\x00\\t\\n\\f\\r <\\[])`).exec(
      text.slice(offset),
    )
    if (!objectHeader)
      throw new ObjectsRefused(`xref object ${num} does not name its generation-zero header`)
    offsets[num] = offset
    const value = new PdfLexer(text, pdf, offset + objectHeader[0].length).readObject()
    if (!value) throw new ObjectsRefused(`active xref object ${num} is unreadable`)
    objects.set(num, value)
  }
  const trailerAt = rows + count * 20
  if (!text.startsWith("trailer", trailerAt))
    throw new ObjectsRefused("multiple xref subsections are unsupported")
  const lexer = new PdfLexer(text, pdf, trailerAt + 7)
  const trailer = lexer.readValue()
  if (trailer?.kind !== "dict") throw new ObjectsRefused("xref has no trailer dictionary")
  const size = trailer.entries.get("Size")
  if (size?.kind !== "number" || size.value !== count)
    throw new ObjectsRefused("trailer Size disagrees with xref count")
  for (const key of ["Prev", "XRefStm", "Encrypt"])
    if (trailer.entries.has(key)) throw new ObjectsRefused(`the trailer uses unsupported /${key}`)
  if (!/^[\r\n ]{0,2}$/.test(text.slice(lexer.pos, end.index)))
    throw new ObjectsRefused("trailer is not immediately followed by final startxref")
  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    let current = value
    for (let hops = 0; current?.kind === "ref" && hops < 32; hops++)
      current = objects.get(current.num)
    return current
  }
  return { offsets, document: { objects, resolve } }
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
  trace: InflateTrace
  plain: Uint8Array
  first: number
  /** Member number to the offset of its pair in the header. */
  pairs: Map<number, number>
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

  constructor(readonly pdf: Uint8Array, private readonly offsets: readonly number[]) {
    this.text = bytesToBinary(pdf)
  }

  /** The active header selected by the final xref table, at its first digit. */
  header(num: number): number | null {
    return this.offsets[num] || null
  }

  body(at: number): number {
    return this.text.indexOf(" obj", at) + 4
  }

  /** A dictionary at `pos` in `text`, and the bytes from `pos` to past its `>>`. */
  private dictAt(text: string, bytes: Uint8Array, pos: number, what: string, window: number) {
    const lexer = new PdfLexer(text, bytes, pos)
    const value = lexer.readValue()
    if (value?.kind !== "dict") throw new ObjectsRefused(`${what} is not a dictionary`)
    if (lexer.pos - pos > window) {
      throw new ObjectsRefused(`${what} is ${lexer.pos - pos} bytes; the proof reads ${window}`)
    }
    const syntax = text.slice(pos, lexer.pos)
    if (/\/[^\s()[\]<>/%]*#/.test(syntax))
      throw new ObjectsRefused(`${what} contains an escaped PDF name`)
    if (/\b\d+\s+[1-9]\d*\s+R\b/.test(syntax))
      throw new ObjectsRefused(`${what} contains a nonzero-generation reference`)
    return { entries: value.entries, end: lexer.pos }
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

  /** The generation-zero definition selected by the final authenticated cross-reference table. */
  locate(num: number, what: string): Loc {
    const at = this.header(num)
    if (at !== null) return { inObjstm: false, at }
    throw new ObjectsRefused(`${what} (object ${num}) is not in the file's active xref table`)
  }

  /** The dictionary at `loc`. */
  dict(loc: Loc, window: number, what: string): Map<string, PdfValue> {
    if (!loc.inObjstm)
      return this.dictAt(this.text, this.pdf, this.body(loc.at), what, window).entries
    const s = this.stm!
    const text = bytesToBinary(s.plain)
    const m = /^(\d+) (\d+)/.exec(text.slice(loc.at))!
    return this.dictAt(text, s.plain, s.first + Number(m[2]), what, window).entries
  }
}

const ref = (value: PdfValue | undefined, what: string): number => {
  if (value?.kind !== "ref") throw new ObjectsRefused(`${what} is not a reference`)
  return value.num
}

/** The first block's offset of a region holding `from`, and whether `until` fits in it. */
function assertFits(from: number, until: number, blocks: number, what: string): void {
  const first = Math.floor(Math.max(0, from) / BLOCK)
  if (until > (first + blocks) * BLOCK) {
    throw new ObjectsRefused(
      `${what} runs ${until - (first + blocks) * BLOCK} bytes past the proof's region`,
    )
  }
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
  const authority = classicXref(pdf)
  const document = authority.document
  const w = new Walker(pdf, authority.offsets)
  const text = w.text

  // ------------------------------------------------------------------ open
  const base = text.indexOf("%PDF-")
  if (base < 0) throw new ObjectsRefused("the file has no %PDF- header")
  if (base !== 0) throw new ObjectsRefused("PDF prefixes are outside the supported xref profile")
  const startxref = text.lastIndexOf("startxref")
  if (startxref < 0) throw new ObjectsRefused("the file has no startxref")
  let p = startxref + 9
  if (!SPACE.has(pdf[p]!)) throw new ObjectsRefused("startxref does not stand alone")
  p += SPACE.has(pdf[p + 1]!) && pdf[p + 1] !== 0 ? 2 : 1
  const offset = /^\d+/.exec(text.slice(p, p + 10))
  if (!offset) throw new ObjectsRefused("startxref names no offset")
  if (pdf.length - Math.floor(startxref / BLOCK) * BLOCK > REGION_BLOCKS.tail * BLOCK) {
    throw new ObjectsRefused("the last startxref is not within a block of the file's end")
  }
  const xrefAt = base + Number(offset[0])
  const classic = text.startsWith("xref", xrefAt)
  let trailerAt = 0
  let xrefObj = 0
  let trailer: Map<string, PdfValue>
  if (classic) {
    trailerAt = text.indexOf("trailer", xrefAt)
    if (trailerAt < 0) throw new ObjectsRefused("the cross-reference table has no trailer")
    const lexer = new PdfLexer(text, pdf, trailerAt + 7)
    const value = lexer.readValue()
    if (value?.kind !== "dict" || lexer.pos - trailerAt - 7 > WINDOW.trailer) {
      throw new ObjectsRefused(`the trailer is not a dictionary within ${WINDOW.trailer} bytes`)
    }
    trailer = value.entries
  } else {
    const m = /^(\d+)/.exec(text.slice(xrefAt, xrefAt + 10))
    if (!m || w.header(Number(m[1])) !== xrefAt) {
      throw new ObjectsRefused("startxref names neither a table nor a cross-reference stream")
    }
    xrefObj = Number(m[1])
    trailer = w.dict({ inObjstm: false, at: xrefAt }, WINDOW.trailer, "the cross-reference stream")
    if (nameValue(trailer.get("Type")) !== "XRef")
      throw new ObjectsRefused("startxref names no XRef stream")
  }
  const catalogLoc = w.locate(ref(trailer.get("Root"), "the trailer's /Root"), "the catalog")
  for (const key of ["Prev", "XRefStm", "Encrypt"])
    if (trailer.has(key)) throw new ObjectsRefused(`the trailer uses unsupported /${key}`)
  const catalog = w.dict(catalogLoc, WINDOW.catalog, "the catalog")
  if (nameValue(catalog.get("Type")) !== "Catalog")
    throw new ObjectsRefused("/Root is not the catalog")
  const pagesRoot = pendingRef(catalog.get("Pages"), "the catalog's /Pages")

  // ------------------------------------------------------------------ the page tree
  const table = await pageTable(document)
  const fontsCommit = tableCommit(table)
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
    const resource = top.num >= PENDING_RESOURCE
    const num = top.num % PENDING_RESOURCE
    const inherited = top.res
    const what = resource ? `resources object ${num}` : `page-tree node ${num}`
    const loc = w.locate(num, what)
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
    const drawn = drawEntries(num, resource ? new Map() : node, resources).map((entry) => ({
      ...entry,
      loc: w.locate(entry.num, `object ${entry.num}, which node ${num} draws through`),
    }))
    for (const entry of drawn) {
      walk.drawsAcc = pushDraw(walk.drawsAcc, entry.num, entry.kind)
      walk.drawsCount += 1
    }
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
    if (stream.len > STREAM_WINDOW)
      throw new ObjectsRefused(`page ${num}'s content stream exceeds STREAM_WINDOW`)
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
      compressedCommit: decodedCommit(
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
    visits.push({ loc, stream, content })
  }
  if (contents.length === 0) throw new ObjectsRefused("the page tree has no page")

  // ------------------------------------------------------------------ the table against the walk
  const listed = walk.fonts.map((f) => f.name)
  if (table.fonts.length !== listed.length || table.fonts.some((f) => !listed.includes(f.name))) {
    throw new ObjectsRefused(
      `the page tree names ${listed.length} fonts and the page proofs read ${table.fonts.length}`,
    )
  }

  // ------------------------------------------------------------------ leaves
  const tree = new BlockTree(pdf)
  const stm = w.stm
  const stmP = new Uint8Array(STM_BOUNDS.plaintext)
  let stmInflate = idleInflate(STM_BOUNDS)
  if (stm) {
    stmInflate = traceOf(
      pdf.subarray(stm.stream.data, stm.stream.data + stm.stream.len),
      STM_BOUNDS,
      `object stream ${stm.num}`,
    )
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

  const opened = cloneState(hashed)
  opened.xrefOffsets = authority.offsets
  if (stm) {
    opened.stmCommit = windowCommit(STM_TAG, stmP, STM_BOUNDS.plaintext, stm.plain.length)
    opened.stmLen = stm.plain.length
    opened.stmFirst = stm.first
  }
  opened.fontsCommit = fontsCommit
  opened.tableFonts = table.fonts.length
  opened.tableRows = table.rows.length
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
      circuit: "objectsOpen",
      inputs: {
        state: stateInputs(hashed),
        at: {
          base,
          startxref_at: startxref,
          xref_is_stream: !classic,
          xref_obj: xrefObj,
          trailer_at: trailerAt,
          catalog: locInput(catalogLoc),
          stm_used: stm !== null,
          stm_at: stm?.stream.at ?? 0,
          stm_num: stm?.num ?? 0,
        },
        regions: {
          head: tree.region(base, REGION_BLOCKS.head),
          tail: tree.region(startxref, REGION_BLOCKS.tail),
          xref: tree.region(xrefAt - 1, REGION_BLOCKS.xref),
          trailer: classic
            ? tree.region(trailerAt, REGION_BLOCKS.trailer)
            : idleRegion(REGION_BLOCKS.trailer),
          catalog: catalogLoc.inObjstm
            ? idleRegion(REGION_BLOCKS.catalog)
            : tree.region(catalogLoc.at - 1, REGION_BLOCKS.catalog),
          stm: stm
            ? tree.region(stm.stream.at - 1, REGION_BLOCKS.stm)
            : idleRegion(REGION_BLOCKS.stm),
        },
        stm: stmInflate,
        table: tableInputs(table),
      },
      stateIn: stateCommit(hashed),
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
      const resource = top.num >= PENDING_RESOURCE
      const num = top.num % PENDING_RESOURCE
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
      for (const entry of drawEntries(num, resource ? new Map() : node, resources)) {
        state.drawsAcc = pushDraw(state.drawsAcc, entry.num, entry.kind)
        state.drawsCount += 1
      }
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
      if (!resource) pushResources(state, resources)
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

  // One `draws` leaf per `DRAWS` objects, unwinding the stack the visits built.
  const idleDraw = {
    at: { live: false, num: 0, kind: DRAW_XOBJECT, at: locInput(NOWHERE) },
    regions: { object: idleRegion(REGION_BLOCKS.object) },
  }
  for (let end = draws.length; end > 0; end -= DRAWS) {
    const from = Math.max(0, end - DRAWS)
    const batch = draws.slice(from, end)
    const before = cloneState(state)
    let prev = 0n
    for (const entry of draws.slice(0, from)) prev = pushDraw(prev, entry.num, entry.kind)
    state.drawsAcc = prev
    state.drawsCount -= batch.length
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
      },
      stateIn: stateCommit(before),
      stateOut: stateCommit(state),
    })
  }

  // One font leaf per table slot, in slot order.
  for (const [slot, def] of table.fonts.entries()) {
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
    state.rowsEnd = table.rows.filter((r) => r.key < BigInt(slot + 1) * 65536n).length
    leaves.push({
      circuit: "objectsFont",
      inputs: {
        state: stateInputs(before),
        stm: stmBytes,
        table: tableInputs(table),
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
    fonts: table.fonts.length,
    draws: draws.length,
    members: w.members,
  }
}

interface DrawPlan {
  num: number
  kind: number
  loc: Loc
}

function pendingRef(value: PdfValue | undefined, what: string): number {
  const num = ref(value, what)
  if (num >= PENDING_RESOURCE) throw new ObjectsRefused(`${what}'s object number is too large`)
  return num
}

function pushResources(state: ObjectsState, resources: PdfValue | undefined): void {
  if (resources?.kind !== "ref") return
  if (state.pending.length >= PENDING_MAX)
    throw new ObjectsRefused(`the page tree keeps over ${PENDING_MAX} nodes pending`)
  state.pending.push({ num: PENDING_RESOURCE + pendingRef(resources, "/Resources"), res: false })
}

/**
 * What a node draws through: every `/XObject` its resources name and every annotation it carries. A
 * `draws` step reads each and refuses a form XObject or an annotation with an appearance stream; an
 * image and a bare annotation cost only the read.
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
  if (annots !== undefined && annots.kind !== "array") {
    throw new ObjectsRefused(`node ${num}'s /Annots is not an inline array`)
  }
  if (annots?.kind === "array") {
    if (annots.items.length > ANNOTS_MAX) {
      throw new ObjectsRefused(
        `node ${num} carries ${annots.items.length} annotations; the proof reads ${ANNOTS_MAX}`,
      )
    }
    for (const item of annots.items) out.push({ num: ref(item, "an annotation"), kind: DRAW_ANNOT })
  }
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
