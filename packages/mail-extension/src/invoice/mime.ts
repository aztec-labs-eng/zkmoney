/**
 * Enough RFC 822 / MIME to walk a message tree and pull attachments out of it.
 *
 * Not a general mail parser: it decodes the structure, the two transfer encodings that carry
 * attachments in practice (base64, quoted-printable) and the header encodings that carry non-ASCII
 * filenames (RFC 2047 encoded-words, RFC 2231 parameter continuations). Everything else is left as
 * bytes for the caller.
 */

import { binaryToBytes, bytesToBinary, decodeBase64, decodeText } from "./bytes"

export interface MimeHeader {
  /** Lower-cased field name. */
  name: string
  /** Unfolded field body, still in its wire encoding. */
  value: string
}

export interface MimePart {
  headers: MimeHeader[]
  /** Lower-cased, e.g. `application/pdf`. Defaults to `text/plain` per RFC 2045. */
  mediaType: string
  charset: string | null
  params: Record<string, string>
  /** Lower-cased disposition token, e.g. `attachment`. */
  disposition: string | null
  filename: string | null
  transferEncoding: string
  /** Transfer-decoded content. Empty for multipart containers. */
  body: Uint8Array
  parts: MimePart[]
  /** Encoded body byte interval in the original message, before transfer decoding. */
  source: { bodyStart: number; bodyEnd: number }
}

export function parseMessage(raw: Uint8Array): MimePart {
  return parsePart(bytesToBinary(raw))
}

/** Depth-first, parents before children. */
export function* walkParts(part: MimePart): Generator<MimePart> {
  yield part
  for (const child of part.parts) yield* walkParts(child)
}

export function leafParts(part: MimePart): MimePart[] {
  return [...walkParts(part)].filter((candidate) => candidate.parts.length === 0)
}

export function headerValue(part: MimePart, name: string): string | null {
  const wanted = name.toLowerCase()
  for (const header of part.headers) {
    if (header.name === wanted) return header.value
  }
  return null
}

export function decodeTextPart(part: MimePart): string {
  return decodeText(part.body, part.charset)
}

function parsePart(text: string, sourceOffset = 0): MimePart {
  const split = findHeaderEnd(text)
  const headers = parseHeaders(text.slice(0, split.headerEnd))
  const bodyText = text.slice(split.bodyStart)

  const contentType = parseParameterized(findHeader(headers, "content-type") ?? "")
  const mediaType = contentType.value.toLowerCase() || "text/plain"
  const disposition = parseParameterized(findHeader(headers, "content-disposition") ?? "")
  const transferEncoding = (findHeader(headers, "content-transfer-encoding") ?? "7bit")
    .trim()
    .toLowerCase()

  const part: MimePart = {
    headers,
    mediaType,
    charset: contentType.params.charset ?? null,
    params: contentType.params,
    disposition: disposition.value.toLowerCase() || null,
    filename: disposition.params.filename ?? contentType.params.name ?? null,
    transferEncoding,
    body: new Uint8Array(0),
    parts: [],
    source: { bodyStart: sourceOffset + split.bodyStart, bodyEnd: sourceOffset + text.length },
  }

  const boundary = contentType.params.boundary
  if (mediaType.startsWith("multipart/") && boundary) {
    part.parts = splitMultipart(bodyText, boundary).map(({ start, end }) =>
      parsePart(bodyText.slice(start, end), sourceOffset + split.bodyStart + start),
    )
    return part
  }

  part.body = decodeTransfer(bodyText, transferEncoding)
  return part
}

function findHeaderEnd(text: string): { headerEnd: number; bodyStart: number } {
  const crlf = text.indexOf("\r\n\r\n")
  const lf = text.indexOf("\n\n")
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { headerEnd: crlf, bodyStart: crlf + 4 }
  if (lf >= 0) return { headerEnd: lf, bodyStart: lf + 2 }
  return { headerEnd: text.length, bodyStart: text.length }
}

function parseHeaders(block: string): MimeHeader[] {
  const headers: MimeHeader[] = []
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      const previous = headers[headers.length - 1]
      if (previous) previous.value += " " + line.trim()
      continue
    }
    const colon = line.indexOf(":")
    if (colon < 0) continue
    headers.push({
      name: line.slice(0, colon).trim().toLowerCase(),
      value: line.slice(colon + 1).trim(),
    })
  }
  return headers
}

function findHeader(headers: MimeHeader[], name: string): string | null {
  for (const header of headers) {
    if (header.name === name) return header.value
  }
  return null
}

interface Parameterized {
  value: string
  params: Record<string, string>
}

/** Parses `value; key=v; key*=utf-8''%E2%82%AC; key*0="a"; key*1="b"` into value plus decoded params. */
function parseParameterized(field: string): Parameterized {
  const segments = splitOutsideQuotes(field, ";")
  const value = (segments.shift() ?? "").trim()
  const sections = new Map<string, Map<number, { text: string; extended: boolean }>>()

  for (const segment of segments) {
    const equals = segment.indexOf("=")
    if (equals < 0) continue
    const rawKey = segment.slice(0, equals).trim().toLowerCase()
    const rawValue = unquote(segment.slice(equals + 1).trim())
    const match = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(rawKey)
    if (!match) continue
    const [, base = rawKey, index, star] = match
    const bucket = sections.get(base) ?? new Map()
    bucket.set(index ? Number(index) : 0, { text: rawValue, extended: Boolean(star) })
    sections.set(base, bucket)
  }

  const params: Record<string, string> = {}
  for (const [key, bucket] of sections) {
    params[key] = joinParameterSections(bucket)
  }
  return { value, params }
}

function joinParameterSections(bucket: Map<number, { text: string; extended: boolean }>): string {
  const ordered = [...bucket.entries()].sort((a, b) => a[0] - b[0])
  const first = ordered[0]?.[1]
  if (!first?.extended) {
    return decodeEncodedWords(ordered.map(([, section]) => section.text).join(""))
  }
  // RFC 2231 extended value: charset'language'percent-encoded-bytes, split across sections.
  const head = /^([^']*)'[^']*'(.*)$/.exec(first.text)
  const charset = head?.[1] || "utf-8"
  const parts = [head?.[2] ?? first.text, ...ordered.slice(1).map(([, section]) => section.text)]
  return decodeText(percentDecode(parts.join("")), charset)
}

function percentDecode(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  let length = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "%" && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) {
      out[length++] = parseInt(text.slice(i + 1, i + 3), 16)
      i += 2
      continue
    }
    out[length++] = text.charCodeAt(i) & 0xff
  }
  return out.subarray(0, length)
}

function splitOutsideQuotes(text: string, separator: string): string[] {
  const segments: string[] = []
  let current = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    if (char === "\\" && quoted) {
      current += char + (text[i + 1] ?? "")
      i++
      continue
    }
    if (char === '"') quoted = !quoted
    if (char === separator && !quoted) {
      segments.push(current)
      current = ""
      continue
    }
    current += char
  }
  segments.push(current)
  return segments
}

function unquote(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(.)/g, "$1")
  }
  return text
}

const ENCODED_WORD = /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g

/** RFC 2047 encoded-words. Whitespace between two adjacent words is separator, not content. */
export function decodeEncodedWords(value: string): string {
  ENCODED_WORD.lastIndex = 0
  let out = ""
  let cursor = 0
  let previousWasWord = false
  for (let match = ENCODED_WORD.exec(value); match; match = ENCODED_WORD.exec(value)) {
    const gap = value.slice(cursor, match.index)
    if (!(previousWasWord && /^\s*$/.test(gap))) out += gap
    const [, charset = "utf-8", encoding = "q", payload = ""] = match
    const bytes =
      encoding.toLowerCase() === "b"
        ? decodeBase64(payload)
        : decodeQuotedPrintable(payload.replace(/_/g, " "))
    out += decodeText(bytes, charset)
    cursor = match.index + match[0].length
    previousWasWord = true
  }
  return out + value.slice(cursor)
}

function decodeTransfer(text: string, encoding: string): Uint8Array {
  if (encoding === "base64") return decodeBase64(text)
  if (encoding === "quoted-printable") return decodeQuotedPrintable(text)
  return binaryToBytes(text)
}

function decodeQuotedPrintable(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  let length = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "=") {
      out[length++] = text.charCodeAt(i) & 0xff
      continue
    }
    const soft = /^=\r?\n/.exec(text.slice(i, i + 3))
    if (soft) {
      i += soft[0].length - 1
      continue
    }
    const hex = text.slice(i + 1, i + 3)
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      out[length++] = parseInt(hex, 16)
      i += 2
      continue
    }
    out[length++] = 0x3d
  }
  return out.subarray(0, length)
}

function splitMultipart(body: string, boundary: string): { start: number; end: number }[] {
  const marker = "--" + boundary
  const segments: { start: number; end: number }[] = []
  let delimiter = indexOfLineStart(body, marker, 0)
  while (delimiter >= 0) {
    if (body.startsWith("--", delimiter + marker.length)) break
    const contentStart = afterLine(body, delimiter)
    const next = indexOfLineStart(body, marker, contentStart)
    const end = next < 0 ? body.length : dropTrailingBreak(body, next)
    segments.push({ start: contentStart, end })
    delimiter = next
  }
  return segments
}

function indexOfLineStart(text: string, needle: string, from: number): number {
  for (
    let index = text.indexOf(needle, from);
    index >= 0;
    index = text.indexOf(needle, index + 1)
  ) {
    if (index === 0 || text[index - 1] === "\n") return index
  }
  return -1
}

function afterLine(text: string, from: number): number {
  const newline = text.indexOf("\n", from)
  return newline < 0 ? text.length : newline + 1
}

/** The line break in front of a boundary delimiter belongs to the delimiter, not the part. */
function dropTrailingBreak(text: string, index: number): number {
  let end = index
  if (end > 0 && text[end - 1] === "\n") end--
  if (end > 0 && text[end - 1] === "\r") end--
  return end
}
