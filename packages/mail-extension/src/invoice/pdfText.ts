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
 * Positioning decides line structure and nothing else. A show operator that draws at a new baseline
 * opens a line and one that draws further along the same baseline writes a space, so the columns of
 * a table land in reading order on one line: a figure and the label in the cell beside it have to
 * reach the classifier together or the label counts for nothing. Column geometry is not
 * reconstructed beyond that, and the text matrix is read as points, so a content stream that scales
 * text space through `cm` gets its lines from the same numbers at a different size.
 */

import {
  dictGet,
  decodePdfStream,
  expandObjectStreams,
  isDict,
  nameValue,
  parsePdfObjects,
  type PdfDocument,
  type PdfValue,
} from "./pdfObjects"
import { bytesToBinary } from "./bytes"

/** Kern that reads as a word gap, in thousandths of an em. Below a space's own width. */
const SPACE_KERN = -180

/** A page tree can name a page twice; this bounds what a hostile one costs. */
const MAX_PAGES = 512

export interface PdfText {
  /** Page text in page order. */
  text: string
  pages: number
  /**
   * Glyph codes no encoding mapped, which read as nothing.
   *
   * Without this an unreadable document and an empty one are the same result. A page whose figures
   * are all unmapped is a font the reader could not follow, not an invoice that prints no total.
   */
  unmapped: number
}

export async function readPdfText(pdf: Uint8Array): Promise<PdfText> {
  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)

  const out: string[] = []
  let unmapped = 0
  const found = pages(document)
  for (const page of found) {
    const fonts = await fontMap(document, page)
    const content = await pageContent(document, page)
    if (content === null) continue
    const drawn = showText(content, fonts)
    unmapped += drawn.unmapped
    out.push(drawn.text)
  }
  return { text: out.join("\n"), pages: found.length, unmapped }
}

/**
 * Pages in page order.
 *
 * Down the catalog's page tree, which is the only thing that states the order: object numbers are
 * assigned by the producer and a file that was incrementally updated has them in no order at all.
 * A file whose tree is damaged or absent falls back to every `/Type /Page` object in the order they
 * were parsed, which is a guess at the order but recovers the text.
 */
function pages(document: PdfDocument): PdfValue[] {
  const walked = pageTree(document)
  if (walked.length > 0) return walked

  const found: PdfValue[] = []
  for (const value of document.objects.values()) {
    if (isDict(value) && nameValue(dictGet(value, "Type")) === "Page") found.push(value)
  }
  return found.slice(0, MAX_PAGES)
}

function pageTree(document: PdfDocument): PdfValue[] {
  const catalog = [...document.objects.values()].find(
    (value) => isDict(value) && nameValue(dictGet(value, "Type")) === "Catalog",
  )
  const out: PdfValue[] = []
  const seen = new Set<PdfValue>()

  const walk = (node: PdfValue | undefined): void => {
    if (!isDict(node) || seen.has(node) || out.length >= MAX_PAGES) return
    seen.add(node)
    const kids = document.resolve(dictGet(node, "Kids"))
    if (kids?.kind === "array") {
      for (const kid of kids.items) walk(document.resolve(kid))
      return
    }
    // A leaf without its `/Type` is still a page when it carries the one thing a page must.
    if (nameValue(dictGet(node, "Type")) === "Page" || dictGet(node, "Contents")) out.push(node)
  }

  walk(document.resolve(dictGet(catalog, "Pages")))
  return out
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

/** `/Resources` is inheritable, so a page naming none takes the page tree node's above it. */
function resourcesOf(document: PdfDocument, page: PdfValue): PdfValue | undefined {
  let node: PdfValue | undefined = page
  for (let hops = 0; node && hops < 32; hops += 1) {
    const found = document.resolve(dictGet(node, "Resources"))
    if (isDict(found)) return found
    node = document.resolve(dictGet(node, "Parent"))
  }
  return undefined
}

/** Resource name to glyph decoder for one page. */
async function fontMap(document: PdfDocument, page: PdfValue): Promise<Map<string, Font>> {
  const map = new Map<string, Font>()
  const fonts = document.resolve(dictGet(resourcesOf(document, page), "Font"))
  if (!isDict(fonts)) return map
  for (const [name, ref] of fonts.entries) {
    const font = document.resolve(ref)
    if (isDict(font)) map.set(name, await fontFor(document, font))
  }
  return map
}

interface Font {
  /**
   * Bytes per glyph code. A composite font addresses a CID, which is two bytes big-endian under
   * Identity-H and every other CMap a producer embeds, and reading those one byte at a time misses
   * every glyph on the page rather than some of them.
   */
  width: 1 | 2
  decode: (code: number) => string
}

const LATIN1: Font = { width: 1, decode: (code) => String.fromCharCode(code) }

async function fontFor(document: PdfDocument, font: PdfValue): Promise<Font> {
  const toUnicode = document.resolve(dictGet(font, "ToUnicode"))
  // Decoded, not raw: producers Flate-compress ToUnicode CMaps, and a subset font names its glyphs
  // /g0, /g100, so Differences says nothing and the CMap is the only thing that maps a code to a
  // digit. Reading it compressed maps every glyph to nothing and yields an empty page, silently.
  const stream = toUnicode?.kind === "stream" ? await decodePdfStream(toUnicode, document) : null
  const cmap = stream === null ? null : cmapFrom(stream)
  const differences = differenceNames(document, font)

  return {
    width: nameValue(dictGet(font, "Subtype")) === "Type0" ? 2 : 1,
    decode: (code) => {
      const mapped = cmap?.get(code)
      if (mapped !== undefined) return mapped
      const named = differences?.get(code)
      if (named !== undefined) return glyphName(named)
      return code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : winAnsi(code)
    },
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
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
  }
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

// Sticky rather than anchored, because a content stream is one long string and matching against a
// fresh `slice` per token costs a copy of the rest of the page for every number on it.
const NUMBER = /[-+.\d]+/y
const NAME = /\/[^\s/[\]()<>{}%]*/y
const OPERATOR = /[A-Za-z*'"]+\d*/y
const OCTAL = /[0-7]{1,3}/y

const isDigitStart = (ch: string): boolean =>
  (ch >= "0" && ch <= "9") || ch === "-" || ch === "+" || ch === "."

const isOperatorStart = (ch: string): boolean =>
  (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "*" || ch === "'" || ch === '"'

const isWhitespace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\f" || ch === "\0"

/** A name is its own shape, so a drawn string that opens with a slash is not read as a font. */
type Operand = string | number | { name: string } | { array: (string | number)[] }

/** Walk a content stream, emitting what the show-text operators draw. */
function showText(content: string, fonts: Map<string, Font>): { text: string; unmapped: number } {
  let text = ""
  let unmapped = 0
  let font = LATIN1
  const stack: Operand[] = []
  let at = 0

  // Where the next show operator draws, against where the line being written started. Both are
  // text-space translations, so they only compare within one content stream.
  let x = 0
  let y = 0
  let lineX = 0
  let lineY = 0
  let leading = 0
  let started = false
  let nextLine = false

  const operand = (back: number): number => {
    const value = stack[stack.length - back]
    return typeof value === "number" ? value : 0
  }

  const place = (run: string) => {
    if (started && run !== "") {
      if (nextLine || y !== lineY) text += "\n"
      else if (x !== lineX && !splitsAFigure(text, run)) text += " "
    }
    started = true
    nextLine = false
    lineX = x
    lineY = y
  }

  const draw = (raw: string) => {
    let run = ""
    for (let i = 0; i + font.width <= raw.length; i += font.width) {
      const code =
        font.width === 1 ? raw.charCodeAt(i) : (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1)
      const glyph = font.decode(code)
      if (glyph === "") unmapped += 1
      run += glyph
    }
    place(run)
    text += run
  }

  while (at < content.length) {
    const ch = content[at]!
    if (ch === "(") {
      const [value, next] = literal(content, at)
      stack.push(value)
      at = next
    } else if (ch === "<" && content[at + 1] === "<") {
      // An operand to a marked-content operator. Tagged PDFs emit one per paragraph, and reading
      // `<</MCID 0>>` as a hex string pushes junk that the next show operator draws.
      at = skipDictionary(content, at)
    } else if (ch === "<") {
      const end = content.indexOf(">", at)
      if (end === -1) break
      stack.push(hexString(content.slice(at + 1, end)))
      at = end + 1
    } else if (ch === "[") {
      const [items, next] = array(content, at)
      stack.push({ array: items })
      at = next
    } else if (ch === "/") {
      NAME.lastIndex = at
      const token = NAME.exec(content)!
      stack.push({ name: token[0].slice(1) })
      at = NAME.lastIndex
    } else if (isDigitStart(ch)) {
      NUMBER.lastIndex = at
      const token = NUMBER.exec(content)!
      stack.push(Number(token[0]))
      at = NUMBER.lastIndex
    } else if (isOperatorStart(ch)) {
      OPERATOR.lastIndex = at
      const op = OPERATOR.exec(content)![0]
      at = OPERATOR.lastIndex

      if (op === "Tf") {
        font = fonts.get(lastName(stack) ?? "") ?? font
      } else if (op === "BI") {
        // The bytes between `ID` and `EI` are image samples, and tokenising them derails the scan
        // for the rest of the page: one unbalanced `(` swallows every figure after it.
        at = skipInlineImage(content, at)
      } else if (op === "BT") {
        x = 0
        y = 0
      } else if (op === "Tm") {
        x = operand(2)
        y = operand(1)
      } else if (op === "Td") {
        x += operand(2)
        y += operand(1)
      } else if (op === "TD") {
        leading = -operand(1)
        x += operand(2)
        y += operand(1)
      } else if (op === "TL") {
        leading = operand(1)
      } else if (op === "T*") {
        y -= leading
        nextLine = true
      } else if (op === "Tj" || op === "'" || op === '"') {
        if (op !== "Tj") {
          y -= leading
          nextLine = true
        }
        const last = stack[stack.length - 1]
        if (typeof last === "string") draw(last)
      } else if (op === "TJ") {
        const last = stack[stack.length - 1]
        if (typeof last === "object" && last !== null && "array" in last) {
          for (const item of last.array) {
            if (typeof item === "string") draw(item)
            else if (item <= SPACE_KERN) text += " "
          }
        }
      }
      stack.length = 0
    } else at += 1
  }
  return { text, unmapped }
}

function lastName(stack: Operand[]): string | null {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const value = stack[i]!
    if (typeof value === "object" && "name" in value) return value.name
  }
  return null
}

/** A `(...)` string, honouring escapes and nesting. Returns the text and the index after it. */
function literal(content: string, start: number): [string, number] {
  let out = ""
  let depth = 0
  let at = start
  while (at < content.length) {
    const ch = content[at]!
    if (ch === "\\") {
      OCTAL.lastIndex = at + 1
      const octal = OCTAL.exec(content)
      if (octal) {
        out += String.fromCharCode(parseInt(octal[0], 8))
        at = OCTAL.lastIndex
        continue
      }
      const next = content[at + 1] ?? ""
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
  for (let i = 0; i < clean.length; i += 2) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16))
  }
  return out
}

function array(content: string, start: number): [(string | number)[], number] {
  const items: (string | number)[] = []
  let at = start + 1
  while (at < content.length && content[at] !== "]") {
    const ch = content[at]!
    if (ch === "(") {
      const [value, next] = literal(content, at)
      items.push(value)
      at = next
    } else if (ch === "<") {
      const end = content.indexOf(">", at)
      if (end === -1) break
      items.push(hexString(content.slice(at + 1, end)))
      at = end + 1
    } else if (isDigitStart(ch)) {
      NUMBER.lastIndex = at
      const token = NUMBER.exec(content)!
      items.push(Number(token[0]))
      at = NUMBER.lastIndex
    } else at += 1
  }
  return [items, at + 1]
}

/**
 * Whether a space between these two runs would break a figure in half.
 *
 * A decimal column is right-aligned by drawing the integer part and the fraction as separate runs,
 * and a figure with a space through it is not a figure at all: the scan wants the digits, the
 * separator and the two decimals in one piece.
 */
function splitsAFigure(before: string, after: string): boolean {
  const last = before.slice(-1)
  const first = after.slice(0, 1)
  // Only across the separator. Two runs of bare digits are joined into a figure neither of them
  // carried, and a figure the page never printed is worse than one it printed and this missed.
  return (/\d/.test(last) && /[.,]/.test(first)) || (/[.,]/.test(last) && /\d/.test(first))
}

/** Past a `<< … >>` dictionary, strings inside it included, which can hold either bracket. */
function skipDictionary(content: string, start: number): number {
  let depth = 0
  let at = start
  while (at < content.length) {
    const ch = content[at]!
    if (ch === "<" && content[at + 1] === "<") {
      depth += 1
      at += 2
    } else if (ch === ">" && content[at + 1] === ">") {
      depth -= 1
      at += 2
      if (depth === 0) return at
    } else if (ch === "(") {
      at = literal(content, at)[1]
    } else if (ch === "<") {
      const end = content.indexOf(">", at)
      if (end === -1) return content.length
      at = end + 1
    } else at += 1
  }
  return at
}

/** Past an inline image: `ID`, its samples, and the `EI` that closes them. */
function skipInlineImage(content: string, start: number): number {
  const id = alone(content, "ID", start)
  if (id === -1) return content.length
  const end = alone(content, "EI", id + 3)
  return end === -1 ? content.length : end + 2
}

/** The next `word` standing on its own, so image samples spelling one do not end the image. */
function alone(content: string, word: string, start: number): number {
  for (let at = start; ; ) {
    const found = content.indexOf(word, at)
    if (found === -1) return -1
    const after = content[found + word.length]
    if (isWhitespace(content[found - 1]) && (after === undefined || isWhitespace(after)))
      return found
    at = found + word.length
  }
}
