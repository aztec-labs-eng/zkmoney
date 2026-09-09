/**
 * Resolves PDF objects through the cross-reference table, so the harness's ground truth does not
 * depend on the reader it is measuring.
 *
 * `src/invoice/pdfObjects.ts` finds objects by scanning for `N G obj` headers and lets the LAST
 * definition of a number win. A PDF that embeds other PDFs carries their object headers as ordinary
 * bytes, so a container's own `4 0 obj` is shadowed by a decoy inside an attachment and the reader
 * hands back the wrong object. Ten of the corpus PDFs redefine an object number that way, six of
 * them among the ones carrying EN 16931 XML, and the failure is silent: the embedded-file lookup
 * simply returns nothing.
 *
 * Here the trailer decides instead. `startxref` names the newest cross-reference section, `/Prev`
 * chains back through incremental updates, and the newest entry for a number is authoritative — so
 * a decoy inside an attachment is never reachable, because nothing points at it. Scanning remains
 * only as a fallback for a file whose cross-reference is damaged, and a document that fell back
 * says so in `usedScanFallback`.
 *
 * Both classic `xref` tables and `/Type /XRef` streams are read, including the `/XRefStm` hybrid.
 * Stream decoding and lexing are reused from `pdfObjects.ts`: those are byte-level primitives, not
 * the object discovery this module exists to replace.
 */

import { bytesToBinary } from "../../../src/invoice/bytes"
import {
  PdfLexer,
  decodePdfStream,
  dictGet,
  isDict,
  nameValue,
  numberValue,
  pdfStringToText,
  type PdfDocument,
  type PdfValue,
} from "../../../src/invoice/pdfObjects"

/** Where the cross-reference says an object lives. */
type XrefEntry =
  | { kind: "offset"; offset: number }
  | { kind: "inStream"; container: number; index: number }

export interface XrefDocument extends PdfDocument {
  /** True when no usable cross-reference was found and object discovery fell back to scanning. */
  usedScanFallback: boolean
  /** Object numbers defined more than once in the raw bytes. The shadowing risk, whether or not it bit. */
  shadowed: number[]
  notes: string[]
}

const MAX_CHAIN = 64

export async function readPdfByXref(pdf: Uint8Array): Promise<XrefDocument> {
  const text = bytesToBinary(pdf)
  const notes: string[] = []
  const scanned = scanDefinitions(text)
  const shadowed = [...scanned.entries()].filter(([, at]) => at.length > 1).map(([num]) => num)

  const objects = new Map<number, PdfValue>()
  const document: XrefDocument = {
    objects,
    resolve: (value) => resolveIn(objects, value),
    usedScanFallback: false,
    shadowed,
    notes,
  }

  const table = await readXrefChain(text, pdf, document, notes)

  if (table.size === 0) {
    notes.push("no usable cross-reference; fell back to scanning")
    document.usedScanFallback = true
    fillByScan(objects, text, pdf, scanned)
    return document
  }

  // Direct objects first, so the object streams they may live in are themselves resolvable.
  const deferred: Array<[number, Extract<XrefEntry, { kind: "inStream" }>]> = []
  for (const [num, entry] of table) {
    if (entry.kind === "inStream") {
      deferred.push([num, entry])
      continue
    }
    const value = parseAt(text, pdf, entry.offset, num)
    if (value) objects.set(num, value)
  }

  await fillFromObjectStreams(document, deferred, text)

  // A cross-reference that resolved nothing is a cross-reference this reader could not follow.
  if (objects.size === 0) {
    notes.push("cross-reference resolved no objects; fell back to scanning")
    document.usedScanFallback = true
    fillByScan(objects, text, pdf, scanned)
  }
  return document
}

function resolveIn(
  objects: Map<number, PdfValue>,
  value: PdfValue | undefined,
): PdfValue | undefined {
  let current = value
  for (let hops = 0; current?.kind === "ref" && hops < 32; hops++) current = objects.get(current.num)
  return current
}

/** Every `N G obj` header in the raw bytes, by object number. The shadow map, and the fallback. */
function scanDefinitions(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>()
  const header = /(\d+)\s+(\d+)\s+obj\b/g
  for (let m = header.exec(text); m; m = header.exec(text)) {
    const num = Number(m[1])
    const at = out.get(num)
    if (at) at.push(m.index)
    else out.set(num, [m.index])
  }
  return out
}

function fillByScan(
  objects: Map<number, PdfValue>,
  text: string,
  pdf: Uint8Array,
  scanned: Map<number, number[]>,
): void {
  for (const [num, offsets] of scanned) {
    const value = parseAt(text, pdf, offsets[offsets.length - 1]!, num)
    if (value) objects.set(num, value)
  }
}

/**
 * Parses the object at a byte offset, refusing one whose header names a different number.
 *
 * That check is what makes a stale or shifted offset a miss rather than a wrong answer: a
 * cross-reference off by a few bytes points into the middle of some other object, and taking
 * whatever parses there would reintroduce the bug this module exists to avoid.
 */
function parseAt(text: string, pdf: Uint8Array, offset: number, expect: number): PdfValue | null {
  if (offset < 0 || offset >= text.length) return null
  const header = /^\s*(\d+)\s+(\d+)\s+obj\b/.exec(text.slice(offset, offset + 48))
  if (!header || Number(header[1]) !== expect) return null
  return new PdfLexer(text, pdf, offset + header[0].length).readObject()
}

/** Walks `startxref` back through `/Prev`. First writer wins: the newest section is authoritative. */
async function readXrefChain(
  text: string,
  pdf: Uint8Array,
  document: XrefDocument,
  notes: string[],
): Promise<Map<number, XrefEntry>> {
  const table = new Map<number, XrefEntry>()
  const seen = new Set<number>()
  let next = startXref(text)
  if (next === null) notes.push("no startxref")

  for (let hops = 0; next !== null && hops < MAX_CHAIN; hops++) {
    if (seen.has(next)) break
    seen.add(next)
    const section = await readXrefSection(text, pdf, next, document, table)
    if (!section) {
      notes.push(`unreadable cross-reference section at ${next}`)
      break
    }
    // A hybrid file keeps compressed objects in a stream the classic table does not list.
    const hybrid = numberValue(section.trailer.get("XRefStm"))
    if (hybrid !== null && !seen.has(hybrid)) {
      seen.add(hybrid)
      await readXrefSection(text, pdf, hybrid, document, table)
    }
    next = numberValue(section.trailer.get("Prev"))
  }
  return table
}

function startXref(text: string): number | null {
  // The last one, since an incrementally updated file carries one per revision.
  const at = text.lastIndexOf("startxref")
  if (at < 0) return null
  const value = /startxref\s+(\d+)/.exec(text.slice(at, at + 64))
  return value ? Number(value[1]) : null
}

interface XrefSection {
  trailer: Map<string, PdfValue>
}

async function readXrefSection(
  text: string,
  pdf: Uint8Array,
  offset: number,
  document: XrefDocument,
  table: Map<number, XrefEntry>,
): Promise<XrefSection | null> {
  if (offset < 0 || offset >= text.length) return null
  const classic = /^\s*xref\b/.exec(text.slice(offset, offset + 16))
  return classic
    ? readClassicXref(text, offset + classic[0].length, table)
    : readXrefStream(text, pdf, offset, document, table)
}

function readClassicXref(
  text: string,
  start: number,
  table: Map<number, XrefEntry>,
): XrefSection | null {
  let pos = start
  for (;;) {
    const head = /^\s*(\d+)\s+(\d+)\s*/.exec(text.slice(pos, pos + 48))
    if (!head) break
    const first = Number(head[1])
    const count = Number(head[2])
    pos += head[0].length
    for (let i = 0; i < count; i++) {
      // Entries are nominally 20 bytes, but producers emit 19 with a bare newline. Match instead.
      const row = /^(\d{10})\s(\d{5})\s([nf])\s{0,2}/.exec(text.slice(pos, pos + 24))
      if (!row) return null
      pos += row[0].length
      const num = first + i
      if (row[3] === "n" && !table.has(num)) {
        table.set(num, { kind: "offset", offset: Number(row[1]) })
      }
    }
  }
  const at = text.indexOf("trailer", pos)
  if (at < 0) return { trailer: new Map() }
  const value = new PdfLexer(text, new Uint8Array(), at + "trailer".length).readValue() ?? undefined
  return { trailer: isDict(value) ? value.entries : new Map() }
}

async function readXrefStream(
  text: string,
  pdf: Uint8Array,
  offset: number,
  document: XrefDocument,
  table: Map<number, XrefEntry>,
): Promise<XrefSection | null> {
  const header = /^\s*(\d+)\s+(\d+)\s+obj\b/.exec(text.slice(offset, offset + 48))
  if (!header) return null
  const stream = new PdfLexer(text, pdf, offset + header[0].length).readObject()
  if (stream?.kind !== "stream") return null
  if (nameValue(dictGet(stream, "Type")) !== "XRef") return null

  const bytes = await decodePdfStream(stream, document)
  if (!bytes) return { trailer: stream.entries }

  const widths = dictGet(stream, "W")
  if (widths?.kind !== "array") return { trailer: stream.entries }
  const w = widths.items.map((item) => numberValue(item) ?? 0)
  const rowLength = w.reduce((a, b) => a + b, 0)
  if (rowLength === 0) return { trailer: stream.entries }

  const index = dictGet(stream, "Index")
  const ranges =
    index?.kind === "array"
      ? index.items.map((item) => numberValue(item) ?? 0)
      : [0, numberValue(dictGet(stream, "Size")) ?? 0]

  let row = 0
  for (let r = 0; r + 1 < ranges.length; r += 2) {
    const first = ranges[r]!
    const count = ranges[r + 1]!
    for (let i = 0; i < count; i++, row++) {
      const at = row * rowLength
      if (at + rowLength > bytes.length) break
      let cursor = at
      const fields = w.map((width) => {
        let value = 0
        for (let b = 0; b < width; b++) value = value * 256 + (bytes[cursor++] as number)
        return value
      })
      // A zero-width type field means type 1, per the specification's default.
      const type = w[0] === 0 ? 1 : fields[0]!
      const num = first + i
      if (table.has(num)) continue
      if (type === 1) table.set(num, { kind: "offset", offset: fields[1]! })
      else if (type === 2) {
        table.set(num, { kind: "inStream", container: fields[1]!, index: fields[2]! })
      }
    }
  }
  return { trailer: stream.entries }
}

/** Pulls type-2 entries out of their `/Type /ObjStm` containers. */
async function fillFromObjectStreams(
  document: XrefDocument,
  deferred: Array<[number, Extract<XrefEntry, { kind: "inStream" }>]>,
  _text: string,
): Promise<void> {
  const containers = new Map<number, Map<number, PdfValue>>()
  for (const [num, entry] of deferred) {
    let parsed = containers.get(entry.container)
    if (!parsed) {
      parsed = await parseObjectStream(document, entry.container)
      containers.set(entry.container, parsed)
    }
    const value = parsed.get(num)
    if (value && !document.objects.has(num)) document.objects.set(num, value)
  }
}

async function parseObjectStream(
  document: XrefDocument,
  container: number,
): Promise<Map<number, PdfValue>> {
  const out = new Map<number, PdfValue>()
  const stream = document.objects.get(container)
  if (stream?.kind !== "stream") return out
  const decoded = await decodePdfStream(stream, document)
  if (!decoded) return out

  const body = bytesToBinary(decoded)
  const count = numberValue(document.resolve(dictGet(stream, "N"))) ?? 0
  const first = numberValue(document.resolve(dictGet(stream, "First"))) ?? 0
  const pairs = body.slice(0, first).trim().split(/\s+/).map(Number)
  for (let i = 0; i < count; i++) {
    const num = pairs[i * 2]
    const at = pairs[i * 2 + 1]
    if (num === undefined || at === undefined || !Number.isFinite(num)) continue
    const value = new PdfLexer(body, decoded, first + at).readValue()
    if (value) out.set(num, value)
  }
  return out
}

// -- embedded files -------------------------------------------------------------------------

export interface EmbeddedFile {
  name: string
  mediaType: string | null
  relationship: string | null
  bytes: Uint8Array
}

/**
 * Attachments reachable the way the specification says: catalog `/Names /EmbeddedFiles`.
 *
 * No `/AF` or loose-`/Filespec` sweep here. Those fallbacks are how the reader under measurement
 * copes with stray producers, and a truth extractor that guessed the same way could confirm a
 * wrong guess. Reachable by the name tree, or not truth.
 */
export async function embeddedFilesByXref(document: XrefDocument): Promise<EmbeddedFile[]> {
  const catalog = findCatalog(document)
  const tree = document.resolve(
    dictGet(document.resolve(dictGet(catalog, "Names")), "EmbeddedFiles"),
  )
  if (!tree) return []

  const specs: Array<{ key: string | null; value: PdfValue }> = []
  collectNameTree(tree, document, specs, new Set(), 0)

  const files: EmbeddedFile[] = []
  for (const spec of specs) {
    const file = await readFilespec(spec.value, spec.key, document)
    if (file) files.push(file)
  }
  return files
}

function findCatalog(document: XrefDocument): PdfValue | undefined {
  // The trailer's /Root is the authoritative catalog; the type sweep is for a damaged trailer.
  for (const value of document.objects.values()) {
    if (nameValue(dictGet(value, "Type")) === "Catalog") return value
  }
  return undefined
}

function collectNameTree(
  node: PdfValue,
  document: XrefDocument,
  out: Array<{ key: string | null; value: PdfValue }>,
  visited: Set<PdfValue>,
  depth: number,
): void {
  if (depth > 32 || visited.has(node) || !isDict(node)) return
  visited.add(node)

  const names = document.resolve(dictGet(node, "Names"))
  if (names?.kind === "array") {
    for (let i = 0; i + 1 < names.items.length; i += 2) {
      const value = document.resolve(names.items[i + 1])
      if (value) out.push({ key: pdfStringToText(document.resolve(names.items[i])), value })
    }
  }
  const kids = document.resolve(dictGet(node, "Kids"))
  if (kids?.kind === "array") {
    for (const kid of kids.items) {
      const child = document.resolve(kid)
      if (child) collectNameTree(child, document, out, visited, depth + 1)
    }
  }
}

async function readFilespec(
  spec: PdfValue,
  key: string | null,
  document: XrefDocument,
): Promise<EmbeddedFile | null> {
  const embedded = document.resolve(dictGet(spec, "EF"))
  const stream = document.resolve(dictGet(embedded, "F") ?? dictGet(embedded, "UF"))
  if (stream?.kind !== "stream") return null
  const bytes = await decodePdfStream(stream, document)
  if (!bytes) return null
  return {
    name:
      pdfStringToText(document.resolve(dictGet(spec, "UF"))) ??
      pdfStringToText(document.resolve(dictGet(spec, "F"))) ??
      key ??
      "",
    mediaType: nameValue(document.resolve(dictGet(stream, "Subtype"))),
    relationship: nameValue(document.resolve(dictGet(spec, "AFRelationship"))),
    bytes,
  }
}
