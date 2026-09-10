/**
 * The PDF objects a page leaf is built from: the catalog's pages in order, each page's inflated
 * content and its inherited `/Resources`, and what a font's CMap and `/Differences` say a code is.
 *
 * Reads the same objects `src/invoice/pdfText.ts` reads and the same way, so the drawn text this
 * lane proves is the text the reader classifies. The objects lane owes the file's page set and font
 * table as proofs; this only finds them.
 */

import { bytesToBinary } from "../../invoice/bytes"
import {
  decodePdfStream,
  dictGet,
  isDict,
  nameValue,
  type PdfDocument,
  type PdfValue,
} from "../../invoice/pdfObjects"

/** A page tree can name a page twice; this bounds what a hostile one costs. */
const MAX_PAGES = 512

/**
 * Pages in page order, down the catalog's page tree. A file whose tree is damaged or absent falls
 * back to every `/Type /Page` object in parse order.
 */
export function pdfPages(document: PdfDocument): PdfValue[] {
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
    if (nameValue(dictGet(node, "Type")) === "Page" || dictGet(node, "Contents")) out.push(node)
  }
  walk(document.resolve(dictGet(catalog, "Pages")))
  if (out.length > 0) return out

  for (const value of document.objects.values()) {
    if (isDict(value) && nameValue(dictGet(value, "Type")) === "Page") out.push(value)
  }
  return out.slice(0, MAX_PAGES)
}

/**
 * Every `/Contents` stream of the page, inflated and joined in order with one `\n` between them:
 * the bytes the leaves are cut from. Null for a page with no stream that inflates.
 */
export async function pageContentBytes(
  document: PdfDocument,
  page: PdfValue,
): Promise<Uint8Array | null> {
  const contents = document.resolve(dictGet(page, "Contents"))
  const streams = contents?.kind === "array" ? contents.items : contents ? [contents] : []
  const parts: Uint8Array[] = []
  for (const item of streams) {
    const stream = document.resolve(item)
    if (stream?.kind !== "stream") continue
    const bytes = await decodePdfStream(stream, document)
    if (bytes !== null) parts.push(bytes)
  }
  if (parts.length === 0) return null
  const total = parts.reduce((sum, p) => sum + p.length, 0) + parts.length - 1
  const out = new Uint8Array(total)
  let at = 0
  parts.forEach((part, i) => {
    if (i > 0) out[at++] = 0x0a
    out.set(part, at)
    at += part.length
  })
  return out
}

/** `/Resources` is inheritable, so a page naming none takes the page tree node's above it. */
export function resourcesOf(document: PdfDocument, page: PdfValue): PdfValue | undefined {
  let node: PdfValue | undefined = page
  for (let hops = 0; node && hops < 32; hops += 1) {
    const found = document.resolve(dictGet(node, "Resources"))
    if (isDict(found)) return found
    node = document.resolve(dictGet(node, "Parent"))
  }
  return undefined
}

/** `/ToUnicode` CMaps, as far as `bfchar` and `bfrange` go. */
export function cmapFrom(raw: Uint8Array): Map<number, string> | null {
  const text = bytesToBinary(raw)
  if (!text.includes("beginbfchar") && !text.includes("beginbfrange")) return null
  const map = new Map<number, string>()
  for (const block of blocks(text, "beginbfchar", "endbfchar")) {
    for (const [, from, to] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(from!, 16), utf16(to!))
    }
  }
  for (const block of blocks(text, "beginbfrange", "endbfrange")) {
    const rows = block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)
    for (const [, lo, hi, start] of rows) {
      const first = parseInt(lo!, 16)
      const last = parseInt(hi!, 16)
      const base = parseInt(start!, 16)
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

/** A CMap destination is UTF-16BE. */
function utf16(hex: string): string {
  let out = ""
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
  }
  return out
}

/** `/Encoding /Differences`: code to glyph name. */
export function differenceNames(document: PdfDocument, font: PdfValue): Map<number, string> | null {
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

/** `/uniXXXX` and the handful of names that carry a figure. Anything else draws nothing. */
export function glyphName(name: string): string {
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name)
  if (uni) return String.fromCharCode(parseInt(uni[1]!, 16))
  return GLYPHS[name] ?? ""
}

const GLYPHS: Record<string, string> = {
  space: " ",
  period: ".",
  comma: ",",
  sterling: "\xa3",
  dollar: "$",
  Euro: "€",
  euro: "€",
  yen: "\xa5",
  hyphen: "-",
  parenleft: "(",
  parenright: ")",
  colon: ":",
}
