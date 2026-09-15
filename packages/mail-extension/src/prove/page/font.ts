/**
 * `pdf_text::font`'s table, built from a page's `/Resources` and mirrored for the witness.
 *
 * The circuit reads a glyph as `/ToUnicode`, then `/Differences`, then WinAnsi, and takes the first
 * two as a sorted table of resolved rows. This builds that table the way `src/invoice/pdfText.ts`
 * decodes a glyph, projected into the eight-bit encoding the classifier reads, and supplies the
 * row hints every glyph lookup wants. The objects lane publishes `fonts_commit` over the same table
 * from the file's own objects; `tableCommit` is that value, so the two proofs are one statement
 * only where the two builders agree, padding included.
 *
 * The row layout is `font.nr`'s: a row covers `key ..= key + span` of one font. A code whose
 * destination is its own WinAnsi projection gets no row, because the fallback reaches the same
 * bytes; consecutive codes with consecutive single-byte destinations, or with none, are one row; a
 * destination longer than `GLYPH_OUT_MAX` gets a row that decodes to nothing, which the circuit
 * counts as unmapped rather than letting the code fall to WinAnsi and draw a byte the page never
 * printed. A font is found by a hinted slot checked by name, so fonts need no order, and a `Tf`
 * naming a font the table does not hold refuses the page. Advances are `DEFAULT_ADV` throughout:
 * the figures scan has no pen and never reads them.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import {
  decodePdfStream,
  dictGet,
  isDict,
  nameValue,
  type PdfDocument,
  type PdfValue,
} from "../../invoice/pdfObjects"
import { toField } from "../tree/field"
import { PageRefused } from "./refused"
import { cmapFrom, differenceNames, glyphName, resourcesOf } from "./pdf"
import {
  DEFAULT_ADV,
  GLYPH_OUT_MAX,
  KEY_END,
  MAX_FONTS,
  MAX_GLYPH_ROWS,
  NAME_MAX_LEN,
  NAME_OVERLONG,
  SLOT_NONE,
  SPAN_MAX,
  TABLE_TAG,
} from "./constants"

export interface FontDef {
  /** Resource name packed big-endian, `NAME_OVERLONG + len` past `NAME_MAX_LEN` bytes or empty. */
  name: bigint
  /** Bytes per glyph code: two for a composite font. */
  width: 1 | 2
}

export interface GlyphRow {
  /** `rowKey` of the font slot and the first code the row covers. */
  key: bigint
  /** Codes past `key` the row also covers, each drawing `out[0]` one further on. */
  span: number
  /** Windows-1252 bytes, zero-padded to `GLYPH_OUT_MAX`. */
  out: [number, number, number]
  outLen: number
  adv: number
  hasOut: boolean
  nextKey: bigint
}

/** The live entries only, sorted. `tableInputs` pads them to the circuit's widths. */
export interface FontTable {
  fonts: FontDef[]
  rows: GlyphRow[]
}

/** `font::WINANSI`: what each eight-bit code draws, in the encoding the classifier reads. */
export const WINANSI = new Uint8Array(256)
for (let c = 0x20; c < 0x7f; c++) WINANSI[c] = c
for (let c = 0xa0; c <= 0xff; c++) WINANSI[c] = c
WINANSI[0x09] = 0x09
WINANSI[0x0a] = 0x0a
WINANSI[0x0d] = 0x0d
WINANSI[0x80] = 0x80
WINANSI[0x92] = 0x92
WINANSI[0x96] = 0x2d
WINANSI[0x97] = 0x2d

/** Code points above Latin-1 with an eight-bit form under the same projection. */
const WINANSI_ABOVE: Record<number, number> = {
  0x20ac: 0x80,
  0x2019: 0x92,
  0x2013: 0x2d,
  0x2014: 0x2d,
}

/** `scan::name_of` over a resource name's bytes. */
export function packName(name: string): bigint {
  if (name.length === 0 || name.length > NAME_MAX_LEN) return NAME_OVERLONG + BigInt(name.length)
  let acc = 0n
  for (let i = 0; i < name.length; i++) acc = acc * 256n + BigInt(name.charCodeAt(i) & 0xff)
  return acc
}

/** `font::row_key`. */
export const rowKey = (font: number, code: number): bigint => BigInt(font) * 65536n + BigInt(code)

/** One UTF-16 unit's Windows-1252 byte, or null where it has no eight-bit form. */
function winAnsiByte(unit: number): number | null {
  if (unit < 0x80) return WINANSI[unit] || null
  if (unit >= 0xa0 && unit <= 0xff) return unit
  return WINANSI_ABOVE[unit] ?? null
}

/**
 * A glyph destination projected into the classifier's encoding: the bytes, `[]` where some unit has
 * no eight-bit form, or null where the destination is longer than a row holds. Both of the last two
 * become a row that decodes to nothing.
 */
export function projectDestination(text: string): number[] | null {
  if (text.length > GLYPH_OUT_MAX) return null
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    const b = winAnsiByte(text.charCodeAt(i))
    if (b === null) return []
    out.push(b)
  }
  return out
}

/** The fonts a page's `/Resources` names, each with what its CMap and `/Differences` say. */
async function pageFonts(
  document: PdfDocument,
  page: PdfValue,
): Promise<{ name: string; width: 1 | 2; codes: Map<number, string> }[]> {
  const out: { name: string; width: 1 | 2; codes: Map<number, string> }[] = []
  const fonts = document.resolve(dictGet(resourcesOf(document, page), "Font"))
  if (!isDict(fonts)) return out
  for (const [name, ref] of fonts.entries) {
    const font = document.resolve(ref)
    if (!isDict(font)) continue
    const toUnicode = document.resolve(dictGet(font, "ToUnicode"))
    const stream = toUnicode?.kind === "stream" ? await decodePdfStream(toUnicode, document) : null
    const cmap = stream === null ? null : cmapFrom(stream)
    const codes = new Map<number, string>(cmap ?? [])
    for (const [code, glyph] of differenceNames(document, font) ?? []) {
      if (!codes.has(code)) codes.set(code, glyphName(glyph))
    }
    out.push({ name, width: nameValue(dictGet(font, "Subtype")) === "Type0" ? 2 : 1, codes })
  }
  return out
}

/** The table one page is read under. Unbounded; `tableInputs` refuses one the leaf cannot hold. */
export async function buildFontTable(document: PdfDocument, page: PdfValue): Promise<FontTable> {
  const found = await pageFonts(document, page)
  const sorted = found
    .map((f) => ({ ...f, packed: packName(f.name) }))
    .sort((a, b) => (a.packed < b.packed ? -1 : a.packed > b.packed ? 1 : 0))
  // Names past `NAME_MAX_LEN` pack to their length alone, and the sorted table holds one of each.
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.packed === sorted[i - 1]!.packed) {
      throw new PageRefused(
        `fonts /${sorted[i - 1]!.name} and /${sorted[i]!.name} pack to one name`,
      )
    }
  }

  const single: GlyphRow[] = []
  sorted.forEach((font, slot) => {
    for (const [code, text] of font.codes) {
      if (code > 0xffff) continue
      // A destination too long for a row decodes to nothing, as one with no eight-bit form does.
      const out = projectDestination(text) ?? []
      // A code whose destination is its own WinAnsi projection needs no row.
      const fallback = code < 256 ? WINANSI[code]! : 0
      const same = out.length === 0 ? fallback === 0 : out.length === 1 && out[0] === fallback
      if (same) continue
      single.push({
        key: rowKey(slot, code),
        span: 0,
        out: [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0],
        outLen: out.length,
        adv: DEFAULT_ADV,
        hasOut: true,
        nextKey: 0n,
      })
    }
  })
  single.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  // Consecutive codes drawing consecutive single bytes, or nothing, are one row with a span.
  const rows: GlyphRow[] = []
  for (const row of single) {
    const prev = rows[rows.length - 1]
    const follows =
      prev !== undefined &&
      row.key === prev.key + BigInt(prev.span) + 1n &&
      row.key / 65536n === prev.key / 65536n &&
      prev.span < SPAN_MAX &&
      row.outLen === prev.outLen &&
      (row.outLen === 0 || (row.outLen === 1 && row.out[0] === prev.out[0] + prev.span + 1))
    if (follows) prev.span += 1
    else rows.push(row)
  }

  const fonts: FontDef[] = sorted.map((font) => ({ name: font.packed, width: font.width }))
  rows.forEach((row, i) => (row.nextKey = rows[i + 1]?.key ?? KEY_END))
  return { fonts, rows }
}

/** Last index whose key is at or below `target`, or `SLOT_NONE` below the first. */
function slotAtOrBelow(keys: readonly bigint[], target: bigint): number {
  let lo = 0
  let hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (keys[mid]! <= target) lo = mid + 1
    else hi = mid
  }
  return lo === 0 ? SLOT_NONE : lo - 1
}

export interface FontHit {
  found: boolean
  slot: number
  width: number
}

/** `font::find_font`, with the slot it wants as a hint. A name no slot carries has no witness. */
export function findFont(table: FontTable, name: bigint): FontHit {
  const slot = table.fonts.findIndex((f) => f.name === name)
  if (slot === -1) throw new PageRefused("Tf names a font the table does not hold")
  return { found: true, slot, width: table.fonts[slot]!.width }
}

/** `fonts[slot].width`, or one before any `Tf`. */
export function fontWidth(table: FontTable, slot: number): number {
  return slot < table.fonts.length ? table.fonts[slot]!.width : 1
}

export interface Glyph {
  /** Bytes drawn. Empty is an unmapped glyph. */
  out: number[]
  /** The row slot `decode` wants as its hint. */
  slot: number
  /** Advance in thousandths of an em: the row's, or `DEFAULT_ADV` where no row covers the code. */
  adv: number
}

/** `font::decode` with the WinAnsi fallback, and the slot it witnesses through. */
export function decodeGlyph(table: FontTable, font: number, code: number): Glyph {
  const key = rowKey(font, code)
  const slot = slotAtOrBelow(
    table.rows.map((r) => r.key),
    key,
  )
  const row = slot === SLOT_NONE ? undefined : table.rows[slot]
  const found = row !== undefined && key - row.key <= BigInt(row.span)
  const adv = found ? row.adv : DEFAULT_ADV
  if (found && row.hasOut) {
    // Inside a range the first byte is shifted by the code's distance from `key`.
    const out = row.out.slice(0, row.outLen)
    if (row.outLen === 1) out[0] = row.out[0] + Number(key - row.key)
    return { out, slot, adv }
  }
  const lo = code & 0xff
  const b = code === lo ? WINANSI[lo]! : 0
  return { out: b === 0 ? [] : [b], slot, adv }
}

/** `font::table_commit`: every slot absorbed, padding included, so no slot moves between proofs. */
export function tableCommit(table: FontTable): bigint {
  assertTableFits(table)
  const packed: bigint[] = [TABLE_TAG, BigInt(table.fonts.length), BigInt(table.rows.length)]
  for (let i = 0; i < MAX_FONTS; i++) {
    const f = table.fonts[i]
    packed.push(f ? f.name * 4n + BigInt(f.width) : 0n)
  }
  for (let i = 0; i < MAX_GLYPH_ROWS; i++) {
    const r = table.rows[i]
    if (!r) {
      packed.push(0n)
      continue
    }
    const out = (BigInt(r.out[0]) * 256n + BigInt(r.out[1])) * 256n + BigInt(r.out[2])
    const head = (r.key * 65536n + BigInt(r.span)) * 16777216n + out
    packed.push(
      ((head * 4n + BigInt(r.outLen)) * 16384n + BigInt(r.adv)) * 2n + (r.hasOut ? 1n : 0n),
    )
  }
  return poseidon2Hash(packed)
}

export function assertTableFits(table: FontTable): void {
  if (table.fonts.length > MAX_FONTS) {
    throw new Error(`page names ${table.fonts.length} fonts, over the table's ${MAX_FONTS}`)
  }
  if (table.rows.length > MAX_GLYPH_ROWS) {
    throw new Error(
      `page resolves ${table.rows.length} glyph rows, over the table's ${MAX_GLYPH_ROWS}`,
    )
  }
}

/** The `table` parameter as `abiEncode` takes it: padded to `MAX_FONTS` and `MAX_GLYPH_ROWS`. */
export function tableInputs(table: FontTable): Record<string, unknown> {
  assertTableFits(table)
  const fonts = []
  for (let i = 0; i < MAX_FONTS; i++) {
    const f = table.fonts[i]
    fonts.push({ name: toField(f?.name ?? 0n), width: f?.width ?? 0 })
  }
  const rows = []
  for (let i = 0; i < MAX_GLYPH_ROWS; i++) {
    const r = table.rows[i]
    rows.push({
      key: toField(r?.key ?? 0n),
      span: r?.span ?? 0,
      out: r?.out ?? [0, 0, 0],
      out_len: r?.outLen ?? 0,
      adv: r?.adv ?? 0,
      has_out: r?.hasOut ?? false,
      next_key: toField(r?.nextKey ?? 0n),
    })
  }
  return { fonts, font_count: table.fonts.length, rows, row_count: table.rows.length }
}
