/**
 * Page text from a PDF, for invoices that print their total only on the document.
 *
 * The embedded-XML path in `pdfEmbedded.ts` reads a ZUGFeRD / Factur-X payload and is exact. Most
 * invoices carry no such payload: the total exists as glyphs in a content stream and nowhere else.
 * This reads those glyphs back.
 *
 * Text is reconstructed from the show-text operators only. Glyph codes are mapped through
 * `/ToUnicode` where the producer supplied one, then `/Differences`, then WinAnsi; a font with none
 * of those reads as Latin-1. That order matters for Type 3 subset fonts, where codes are arbitrary
 * (`/g0`, `/g100`) and `/ToUnicode` is the only thing that says what they mean.
 *
 * Positioning is used for line structure and nothing else: a vertical move ends a line and a large
 * negative kern inside a `TJ` array is a space. Column geometry is not reconstructed, so a figure
 * and its label land on one line in reading order, which is what the classifier scores.
 */

import {
  dictGet,
  decodePdfStream,
  expandObjectStreams,
  isDict,
  nameValue,
  numberValue,
  parsePdfObjects,
  type PdfDocument,
  type PdfValue,
} from "./pdfObjects"
import { bytesToBinary } from "./bytes"

/** Kern that reads as a word gap, in thousandths of an em. Below a space's own width. */
const SPACE_KERN = -180

export async function readPdfText(pdf: Uint8Array): Promise<string> {
  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)

  const out: string[] = []
  for (const page of pages(document)) {
    const fonts = await fontMap(document, page)
    const content = await pageContent(document, page)
    if (content !== null) out.push(showText(content, fonts))
  }
  return out.join("\n")
}

/** Pages in document order, falling back to a scan when the page tree is damaged. */
function pages(document: PdfDocument): PdfValue[] {
  const found: PdfValue[] = []
  for (const value of document.objects.values()) {
    if (isDict(value) && nameValue(dictGet(value, "Type")) === "Page") found.push(value)
  }
  return found
}

async function pageContent(document: PdfDocument, page: PdfValue): Promise<string | null> {
  const contents = document.resolve(dictGet(page, "Contents"))
  const streams = contents?.kind === "array" ? contents.items : contents ? [contents] : []
  const parts: string[] = []
  for (const item of streams) {
    const stream = document.resolve(item)
    if (stream?.kind !== "stream") continue
    const bytes = await decodePdfStream(stream, document)
    if (bytes !== null) parts.push(bytesToBinary(bytes))
  }
  return parts.length === 0 ? null : parts.join("\n")
}

/** Resource name to glyph decoder for one page. */
async function fontMap(document: PdfDocument, page: PdfValue): Promise<Map<string, Decoder>> {
  const map = new Map<string, Decoder>()
  const fonts = document.resolve(dictGet(document.resolve(dictGet(page, "Resources")), "Font"))
  if (!isDict(fonts)) return map
  for (const [name, ref] of fonts.entries) {
    const font = document.resolve(ref)
    if (isDict(font)) map.set(name, await decoderFor(document, font))
  }
  return map
}

type Decoder = (code: number) => string

async function decoderFor(document: PdfDocument, font: PdfValue): Promise<Decoder> {
  const toUnicode = document.resolve(dictGet(font, "ToUnicode"))
  // Decoded, not raw: producers Flate-compress ToUnicode CMaps, and a subset font names its glyphs
  // /g0, /g100, so Differences says nothing and the CMap is the only thing that maps a code to a
  // digit. Reading it compressed maps every glyph to nothing and yields an empty page, silently.
  const stream = toUnicode?.kind === "stream" ? await decodePdfStream(toUnicode, document) : null
  const cmap = stream === null ? null : cmapFrom(stream)
  const differences = differenceNames(document, font)

  return (code) => {
    const mapped = cmap?.get(code)
    if (mapped !== undefined) return mapped
    const named = differences?.get(code)
    if (named !== undefined) return glyphName(named)
    return code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : winAnsi(code)
  }
}

/** `/ToUnicode` CMaps, as far as `bfchar` and `bfrange` go. */
function cmapFrom(raw: Uint8Array): Map<number, string> | null {
  const text = bytesToBinary(raw)
  if (!text.includes("beginbfchar") && !text.includes("beginbfrange")) return null
  const map = new Map<number, string>()

  for (const block of blocks(text, "beginbfchar", "endbfchar")) {
    const pairs = [...block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)]
    for (const [, from, to] of pairs) map.set(parseInt(from!, 16), utf16(to!))
  }
  for (const block of blocks(text, "beginbfrange", "endbfrange")) {
    const rows = [...block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)]
    for (const [, lo, hi, start] of rows) {
      const first = parseInt(lo!, 16)
      const last = parseInt(hi!, 16)
      const base = parseInt(start!, 16)
      // A runaway range would allocate without bound; a CMap never legitimately spans one.
      if (last < first || last - first > 0xffff) continue
      for (let i = 0; i <= last - first; i += 1) map.set(first + i, String.fromCodePoint(base + i))
    }
  }
  return map.size === 0 ? null : map
}

function blocks(text: string, open: string, close: string): string[] {
  const out: string[] = []
  let at = 0
  for (;;) {
    const start = text.indexOf(open, at)
    if (start === -1) break
    const end = text.indexOf(close, start)
    if (end === -1) break
    out.push(text.slice(start + open.length, end))
    at = end + close.length
  }
  return out
}

/** A CMap destination is UTF-16BE, so a surrogate pair is one character. */
function utf16(hex: string): string {
  let out = ""
  for (let i = 0; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
  return out
}

function differenceNames(document: PdfDocument, font: PdfValue): Map<number, string> | null {
  const encoding = document.resolve(dictGet(font, "Encoding"))
  const list = document.resolve(dictGet(encoding, "Differences"))
  if (list?.kind !== "array") return null
  const map = new Map<number, string>()
  let code = 0
  for (const item of list.items) {
    if (item.kind === "number") code = item.value
    else if (item.kind === "name") map.set(code++, item.value)
  }
  return map
}

/** `/uniXXXX` and the handful of names that carry a figure. Anything else contributes nothing. */
function glyphName(name: string): string {
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name)
  if (uni) return String.fromCharCode(parseInt(uni[1]!, 16))
  return GLYPHS[name] ?? ""
}

const GLYPHS: Record<string, string> = {
  space: " ",
  period: ".",
  comma: ",",
  sterling: "£",
  dollar: "$",
  Euro: "€",
  euro: "€",
  yen: "¥",
  hyphen: "-",
  parenleft: "(",
  parenright: ")",
  colon: ":",
}

/** The WinAnsi range above Latin-1 that matters to money. */
const WIN_ANSI: Record<number, string> = { 0x80: "€", 0x92: "’", 0x96: "-", 0x97: "-" }

/**
 * Whitespace a producer wrote into the string itself is structure, not an unmappable glyph.
 * Dropping it runs two labelled lines together and the remittance block stops parsing.
 */
const winAnsi = (code: number): string =>
  WIN_ANSI[code] ??
  (code === 0x0a || code === 0x0d || code === 0x09
    ? String.fromCharCode(code)
    : code >= 0xa0
      ? String.fromCharCode(code)
      : "")

/**
 * Walk a content stream, emitting what the show-text operators draw.
 *
 * A hand tokeniser rather than the object lexer: content streams carry operators, which are not
 * PDF objects, and the only structures needed are strings, numbers, names and arrays.
 */
function showText(content: string, fonts: Map<string, Decoder>): string {
  let out = ""
  let decoder: Decoder = (code) => String.fromCharCode(code)
  const stack: (string | number | { array: (string | number)[] })[] = []
  let at = 0

  const draw = (raw: string) => {
    for (let i = 0; i < raw.length; i += 1) out += decoder(raw.charCodeAt(i))
  }

  while (at < content.length) {
    const ch = content[at]!
    if (ch === "(") {
      const [text, next] = literal(content, at)
      stack.push(text)
      at = next
    } else if (ch === "<" && content[at + 1] !== "<") {
      const end = content.indexOf(">", at)
      if (end === -1) break
      stack.push(hexString(content.slice(at + 1, end)))
      at = end + 1
    } else if (ch === "[") {
      const [items, next] = array(content, at)
      stack.push({ array: items })
      at = next
    } else if (ch === "/") {
      const token = /^\/([^\s/[\]()<>]*)/.exec(content.slice(at))!
      stack.push(`/${token[1]}`)
      at += token[0].length
    } else if (/[-+.\d]/.test(ch)) {
      const token = /^[-+.\d]+/.exec(content.slice(at))!
      stack.push(Number(token[0]))
      at += token[0].length
    } else if (/[A-Za-z'"*]/.test(ch)) {
      const token = /^[A-Za-z*'"]+\d*/.exec(content.slice(at))!
      const op = token[0]
      at += op.length

      if (op === "Tf") {
        const name = stack[stack.length - 2]
        decoder = (typeof name === "string" && fonts.get(name.slice(1))) || decoder
      } else if (op === "Tj" || op === "'" || op === '"') {
        if (op !== "Tj") out += "\n"
        const last = stack[stack.length - 1]
        if (typeof last === "string") draw(last)
      } else if (op === "TJ") {
        const last = stack[stack.length - 1]
        if (typeof last === "object" && last !== null && "array" in last) {
          for (const item of last.array) {
            if (typeof item === "string") draw(item)
            else if (item <= SPACE_KERN) out += " "
          }
        }
      } else if (op === "Td" || op === "TD" || op === "T*" || op === "Tm" || op === "ET") {
        out += "\n"
      }
      stack.length = 0
    } else at += 1
  }
  return out
}

/** A `(...)` string, honouring escapes and nesting. Returns the text and the index after it. */
function literal(content: string, start: number): [string, number] {
  let out = ""
  let depth = 0
  let at = start
  while (at < content.length) {
    const ch = content[at]!
    if (ch === "\\") {
      const next = content[at + 1] ?? ""
      const octal = /^[0-7]{1,3}/.exec(content.slice(at + 1))
      if (octal) {
        out += String.fromCharCode(parseInt(octal[0], 8))
        at += 1 + octal[0].length
        continue
      }
      out += ESCAPES[next] ?? next
      at += 2
      continue
    }
    if (ch === "(") {
      depth += 1
      if (depth > 1) out += ch
      at += 1
      continue
    }
    if (ch === ")") {
      depth -= 1
      at += 1
      if (depth === 0) return [out, at]
      out += ch
      continue
    }
    out += ch
    at += 1
  }
  return [out, at]
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }

function hexString(hex: string): string {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, "")
  let out = ""
  for (let i = 0; i < clean.length; i += 2) out += String.fromCharCode(parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16))
  return out
}

function array(content: string, start: number): [(string | number)[], number] {
  const items: (string | number)[] = []
  let at = start + 1
  while (at < content.length && content[at] !== "]") {
    const ch = content[at]!
    if (ch === "(") {
      const [text, next] = literal(content, at)
      items.push(text)
      at = next
    } else if (ch === "<") {
      const end = content.indexOf(">", at)
      if (end === -1) break
      items.push(hexString(content.slice(at + 1, end)))
      at = end + 1
    } else if (/[-+.\d]/.test(ch)) {
      const token = /^[-+.\d]+/.exec(content.slice(at))!
      items.push(Number(token[0]))
      at += token[0].length
    } else at += 1
  }
  return [items, at + 1]
}
