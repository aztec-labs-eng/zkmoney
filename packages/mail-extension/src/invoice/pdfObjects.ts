/**
 * A minimal PDF object reader: enough to find indirect objects, decode Flate streams and expand
 * object streams. Consumed by the EmbeddedFiles reader in `pdfEmbedded.ts`.
 *
 * Deliberate limits, because a full PDF implementation is not the job here:
 *
 * - Objects are found by scanning for `N G obj` headers rather than by following the cross-reference
 *   table, so damaged or incrementally-updated files still yield their objects, the last definition
 *   of an object number winning. Generation numbers are ignored.
 * - `FlateDecode` (with PNG predictors) is the only stream filter. Anything else is reported unsupported.
 * - Encrypted PDFs are not decrypted; their strings and streams read as ciphertext.
 *
 * Inflate runs on DecompressionStream, which makes decoding async.
 */

import { binaryToBytes, bytesToBinary, concatBytes } from "./bytes"

export type PdfValue =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "number"; value: number }
  | { kind: "name"; value: string }
  | { kind: "string"; value: Uint8Array }
  | { kind: "ref"; num: number }
  | { kind: "array"; items: PdfValue[] }
  | { kind: "dict"; entries: Map<string, PdfValue> }
  | { kind: "stream"; entries: Map<string, PdfValue>; raw: Uint8Array }

export interface PdfDocument {
  objects: Map<number, PdfValue>
  resolve: (value: PdfValue | undefined) => PdfValue | undefined
}

const WHITESPACE = new Set([" ", "\t", "\r", "\n", "\f", "\0"])
const DELIMITERS = new Set(["(", ")", "<", ">", "[", "]", "{", "}", "/", "%"])

export function isDict(
  value: PdfValue | undefined,
): value is Extract<PdfValue, { kind: "dict" | "stream" }> {
  return value?.kind === "dict" || value?.kind === "stream"
}

export function dictGet(value: PdfValue | undefined, key: string): PdfValue | undefined {
  return isDict(value) ? value.entries.get(key) : undefined
}

/** PDF text strings are PDFDocEncoded unless they carry a UTF-16BE byte-order mark. */
export function pdfStringToText(value: PdfValue | undefined): string | null {
  if (value?.kind !== "string") return null
  const bytes = value.value
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ""
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] as number) << 8) | (bytes[i + 1] as number))
    }
    return out
  }
  return new TextDecoder("utf-8").decode(bytes)
}

export function parsePdfObjects(pdf: Uint8Array): PdfDocument {
  const text = bytesToBinary(pdf)
  const objects = new Map<number, PdfValue>()
  const header = /(\d+)\s+(\d+)\s+obj\b/g
  let guard = 0

  for (let match = header.exec(text); match; match = header.exec(text)) {
    if (match.index < guard) continue
    const lexer = new PdfLexer(text, pdf, match.index + match[0].length)
    const value = lexer.readObject()
    if (value) objects.set(Number(match[1]), value)
    guard = lexer.pos
    header.lastIndex = Math.max(header.lastIndex, guard)
  }

  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    let current = value
    for (let hops = 0; current?.kind === "ref" && hops < 32; hops++)
      current = objects.get(current.num)
    return current
  }
  return { objects, resolve }
}

/** Expands `/Type /ObjStm` containers in place, so compressed objects resolve like any other. */
export async function expandObjectStreams(document: PdfDocument): Promise<void> {
  for (const value of [...document.objects.values()]) {
    if (value.kind !== "stream") continue
    if (nameValue(dictGet(value, "Type")) !== "ObjStm") continue
    const decoded = await decodePdfStream(value, document)
    if (!decoded) continue
    const text = bytesToBinary(decoded)
    const count = numberValue(document.resolve(dictGet(value, "N"))) ?? 0
    const first = numberValue(document.resolve(dictGet(value, "First"))) ?? 0
    const pairs = text.slice(0, first).trim().split(/\s+/).map(Number)
    for (let i = 0; i < count; i++) {
      const num = pairs[i * 2]
      const offset = pairs[i * 2 + 1]
      if (num === undefined || offset === undefined || !Number.isFinite(num)) continue
      const nested = new PdfLexer(text, decoded, first + offset).readValue()
      // Objects defined outside the stream are newer than the container, so never overwrite them.
      if (nested && !document.objects.has(num)) document.objects.set(num, nested)
    }
  }
}

export function numberValue(value: PdfValue | undefined): number | null {
  return value?.kind === "number" ? value.value : null
}

export function nameValue(value: PdfValue | undefined): string | null {
  return value?.kind === "name" ? value.value : null
}

/** Returns null when the stream uses a filter this reader does not implement; `problems` says why. */
export async function decodePdfStream(
  stream: PdfValue,
  document: PdfDocument,
  problems?: string[],
): Promise<Uint8Array | null> {
  if (stream.kind !== "stream") return null
  const filterValue = document.resolve(dictGet(stream, "Filter"))
  const filters =
    filterValue?.kind === "array"
      ? filterValue.items.map((item) => nameValue(document.resolve(item)))
      : [nameValue(filterValue)]
  const parmsValue = document.resolve(dictGet(stream, "DecodeParms"))
  const parms =
    parmsValue?.kind === "array"
      ? parmsValue.items.map((item) => document.resolve(item))
      : [parmsValue]

  let bytes = stream.raw
  for (let i = 0; i < filters.length; i++) {
    const filter = filters[i]
    if (!filter) continue
    if (filter !== "FlateDecode" && filter !== "Fl") {
      problems?.push(`unsupported stream filter ${filter}`)
      return null
    }
    const inflated = await inflate(bytes)
    if (!inflated) {
      problems?.push("flate stream did not inflate")
      return null
    }
    bytes = undoPredictor(inflated, parms[i], document)
  }
  return bytes
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    const out = await tryDecompress(bytes, format)
    if (out) return out
  }
  return null
}

async function tryDecompress(
  bytes: Uint8Array,
  format: "deflate" | "deflate-raw",
): Promise<Uint8Array | null> {
  try {
    const stream = new DecompressionStream(format)
    const writer = stream.writable.getWriter()
    void writer.write(bytes).catch(() => {})
    void writer.close().catch(() => {})
    const reader = stream.readable.getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) chunks.push(value)
    }
    return concatBytes(chunks)
  } catch {
    return null
  }
}

/** PNG predictors (`/Predictor >= 10`), as used by cross-reference and object streams. */
function undoPredictor(
  bytes: Uint8Array,
  parms: PdfValue | undefined,
  document: PdfDocument,
): Uint8Array {
  const predictor = numberValue(document.resolve(dictGet(parms, "Predictor"))) ?? 1
  if (predictor < 10) return bytes
  const colors = numberValue(document.resolve(dictGet(parms, "Colors"))) ?? 1
  const bits = numberValue(document.resolve(dictGet(parms, "BitsPerComponent"))) ?? 8
  const columns = numberValue(document.resolve(dictGet(parms, "Columns"))) ?? 1
  const pixel = Math.max(1, Math.ceil((colors * bits) / 8))
  const rowLength = Math.ceil((colors * bits * columns) / 8)

  const rows = Math.floor(bytes.length / (rowLength + 1))
  const out = new Uint8Array(rows * rowLength)
  let previous = new Uint8Array(rowLength)
  for (let row = 0; row < rows; row++) {
    const tag = bytes[row * (rowLength + 1)] as number
    const source = bytes.subarray(row * (rowLength + 1) + 1, (row + 1) * (rowLength + 1))
    const current = new Uint8Array(rowLength)
    for (let i = 0; i < rowLength; i++) {
      const raw = source[i] ?? 0
      const left = i >= pixel ? (current[i - pixel] as number) : 0
      const up = previous[i] as number
      const upLeft = i >= pixel ? (previous[i - pixel] as number) : 0
      current[i] = (raw + predictorAddend(tag, left, up, upLeft)) & 0xff
    }
    out.set(current, row * rowLength)
    previous = current
  }
  return out
}

function predictorAddend(tag: number, left: number, up: number, upLeft: number): number {
  switch (tag) {
    case 1:
      return left
    case 2:
      return up
    case 3:
      return (left + up) >> 1
    case 4:
      return paeth(left, up, upLeft)
    default:
      return 0
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export class PdfLexer {
  constructor(
    private readonly text: string,
    private readonly bytes: Uint8Array,
    public pos: number,
  ) {}

  /** Reads one indirect object body, attaching stream bytes when the dictionary is followed by `stream`. */
  readObject(): PdfValue | null {
    const value = this.readValue()
    if (!value || value.kind !== "dict") return value
    this.skipSpace()
    if (!this.text.startsWith("stream", this.pos)) return value
    this.pos += "stream".length
    if (this.text[this.pos] === "\r") this.pos++
    if (this.text[this.pos] === "\n") this.pos++
    const start = this.pos
    const end = this.findStreamEnd(start, value)
    const terminator = this.text.indexOf("endstream", end)
    this.pos = terminator < 0 ? this.text.length : terminator + "endstream".length
    return { kind: "stream", entries: value.entries, raw: this.bytes.subarray(start, end) }
  }

  /** Trusts `/Length` only when `endstream` actually follows it. */
  private findStreamEnd(start: number, dict: Extract<PdfValue, { kind: "dict" }>): number {
    const declared = dict.entries.get("Length")
    if (declared?.kind === "number") {
      const end = start + declared.value
      if (/^\s*endstream/.test(this.text.slice(end, end + 12))) return end
    }
    const found = this.text.indexOf("endstream", start)
    if (found < 0) return this.text.length
    let end = found
    if (this.text[end - 1] === "\n") end--
    if (this.text[end - 1] === "\r") end--
    return end
  }

  readValue(): PdfValue | null {
    this.skipSpace()
    const char = this.text[this.pos]
    if (char === undefined) return null
    if (char === "/") return { kind: "name", value: this.readName() }
    if (char === "(") return { kind: "string", value: this.readLiteralString() }
    if (char === "[") return this.readArray()
    if (this.text.startsWith("<<", this.pos)) return this.readDict()
    if (char === "<") return { kind: "string", value: this.readHexString() }
    if (this.text.startsWith("true", this.pos))
      return this.advance(4, { kind: "bool", value: true })
    if (this.text.startsWith("false", this.pos))
      return this.advance(5, { kind: "bool", value: false })
    if (this.text.startsWith("null", this.pos)) return this.advance(4, { kind: "null" })
    if (/[-+.\d]/.test(char)) return this.readNumberOrRef()
    this.pos++
    return null
  }

  private advance<T extends PdfValue>(length: number, value: T): T {
    this.pos += length
    return value
  }

  private skipSpace(): void {
    for (;;) {
      while (this.pos < this.text.length && WHITESPACE.has(this.text[this.pos] as string))
        this.pos++
      if (this.text[this.pos] !== "%") return
      while (this.pos < this.text.length && !"\r\n".includes(this.text[this.pos] as string))
        this.pos++
    }
  }

  private readName(): string {
    this.pos++
    const start = this.pos
    while (
      this.pos < this.text.length &&
      !WHITESPACE.has(this.text[this.pos] as string) &&
      !DELIMITERS.has(this.text[this.pos] as string)
    ) {
      this.pos++
    }
    return this.text
      .slice(start, this.pos)
      .replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  }

  private readLiteralString(): Uint8Array {
    this.pos++
    let out = ""
    let depth = 1
    while (this.pos < this.text.length) {
      const char = this.text[this.pos++] as string
      if (char === "\\") {
        out += this.readStringEscape()
        continue
      }
      if (char === "(") depth++
      if (char === ")" && --depth === 0) break
      out += char
    }
    return binaryToBytes(out)
  }

  private readStringEscape(): string {
    const char = this.text[this.pos++] as string
    const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }
    if (simple[char]) return simple[char] as string
    if (char === "\n") return ""
    if (char === "\r") {
      if (this.text[this.pos] === "\n") this.pos++
      return ""
    }
    if (/[0-7]/.test(char)) {
      let octal = char
      while (octal.length < 3 && /[0-7]/.test(this.text[this.pos] ?? ""))
        octal += this.text[this.pos++]
      return String.fromCharCode(parseInt(octal, 8) & 0xff)
    }
    return char
  }

  private readHexString(): Uint8Array {
    this.pos++
    const end = this.text.indexOf(">", this.pos)
    const stop = end < 0 ? this.text.length : end
    const digits = this.text.slice(this.pos, stop).replace(/[^0-9a-f]/gi, "")
    this.pos = stop + 1
    const padded = digits.length % 2 ? digits + "0" : digits
    const out = new Uint8Array(padded.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16)
    return out
  }

  private readArray(): PdfValue {
    this.pos++
    const items: PdfValue[] = []
    while (this.pos < this.text.length) {
      this.skipSpace()
      if (this.text[this.pos] === "]") {
        this.pos++
        break
      }
      const before = this.pos
      const item = this.readValue()
      if (item) items.push(item)
      if (this.pos === before) this.pos++
    }
    return { kind: "array", items }
  }

  private readDict(): PdfValue {
    this.pos += 2
    const entries = new Map<string, PdfValue>()
    while (this.pos < this.text.length) {
      this.skipSpace()
      if (this.text.startsWith(">>", this.pos)) {
        this.pos += 2
        break
      }
      if (this.text[this.pos] !== "/") {
        const before = this.pos
        this.readValue()
        if (this.pos === before) this.pos++
        continue
      }
      const key = this.readName()
      const value = this.readValue()
      if (value) entries.set(key, value)
    }
    return { kind: "dict", entries }
  }

  private readNumberOrRef(): PdfValue {
    const number = this.readNumber()
    if (Number.isInteger(number) && number >= 0) {
      const save = this.pos
      this.skipSpace()
      if (/\d/.test(this.text[this.pos] ?? "")) {
        this.readNumber()
        this.skipSpace()
        if (this.text[this.pos] === "R" && !/[a-z0-9]/i.test(this.text[this.pos + 1] ?? "")) {
          this.pos++
          return { kind: "ref", num: number }
        }
      }
      this.pos = save
    }
    return { kind: "number", value: number }
  }

  private readNumber(): number {
    const start = this.pos
    if (/[-+]/.test(this.text[this.pos] ?? "")) this.pos++
    while (/[\d.]/.test(this.text[this.pos] ?? "")) this.pos++
    return Number(this.text.slice(start, this.pos)) || 0
  }
}
