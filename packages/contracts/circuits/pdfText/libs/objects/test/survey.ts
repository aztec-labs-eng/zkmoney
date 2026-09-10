/**
 * Survey the local invoice corpus for the shapes the object lane has to bound.
 *
 * Reads `packages/mail-extension/test/corpus/invoices/*.pdf` (gitignored, never committed) and
 * prints, per file: the cross-reference form, object streams, the page tree, and per page every
 * font with its encoding, its `/ToUnicode` stream and what inflating it costs. Nothing is written.
 *
 *     cd packages/mail-extension && pnpm dlx tsx ../contracts/circuits/pdfText/libs/objects/test/survey.ts
 */

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import {
  dictGet,
  isDict,
  nameValue,
  numberValue,
  type PdfDocument,
  type PdfValue,
} from "../../../../../../mail-extension/src/invoice/pdfObjects"
import { readPdfByXref } from "../../../../../../mail-extension/test/corpus/lib/xref"
import { parseDeflate } from "../../../../../../mail-extension/src/prove/inflate/parse"

const CORPUS =
  process.env.INVOICE_CORPUS ??
  new URL("../../../../../../mail-extension/test/corpus/invoices/", import.meta.url).pathname

const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1")

interface ObjSpan {
  num: number
  offset: number
  bodyStart: number
  /** Bytes from the body start to `stream` or `endobj`. */
  dictBytes: number
  isStream: boolean
}

/** Every `N G obj` header, by object number, with the byte extent of the body before any stream. */
function spans(text: string): Map<number, ObjSpan[]> {
  const out = new Map<number, ObjSpan[]>()
  const header = /(\d+)\s+(\d+)\s+obj\b/g
  for (let m = header.exec(text); m; m = header.exec(text)) {
    const bodyStart = m.index + m[0].length
    const endobj = text.indexOf("endobj", bodyStart)
    const streamKw = text.indexOf("stream", bodyStart)
    const isStream = streamKw >= 0 && (endobj < 0 || streamKw < endobj)
    const end = isStream ? streamKw : endobj < 0 ? text.length : endobj
    const span: ObjSpan = {
      num: Number(m[1]),
      offset: m.index,
      bodyStart,
      dictBytes: end - bodyStart,
      isStream,
    }
    const list = out.get(span.num)
    if (list) list.push(span)
    else out.set(span.num, [span])
  }
  return out
}

function xrefForm(text: string): string {
  const at = text.lastIndexOf("startxref")
  if (at < 0) return "none"
  const m = /startxref\s+(\d+)/.exec(text.slice(at, at + 64))
  if (!m) return "none"
  const off = Number(m[1])
  const head = text.slice(off, off + 64)
  let form = /^\s*xref/.test(head) ? "classic" : /\d+\s+\d+\s+obj/.test(head) ? "stream" : "??"
  const prevs = (text.match(/\/Prev\s+\d+/g) ?? []).length
  const hybrid = /\/XRefStm/.test(text)
  return `${form}${hybrid ? "+XRefStm" : ""}${prevs ? ` (/Prev x${prevs})` : ""}`
}

interface CMapStats {
  codespace: number
  bfchar: number
  bfrangeSingle: number
  bfrangeArray: number
  rows: number
  maxSrcBytes: number
  maxDstUnits: number
  nonBmp: number
  nonWinAnsi: number
  dupCodes: number
}

function cmapStats(cmap: string): CMapStats {
  const s: CMapStats = {
    codespace: 0,
    bfchar: 0,
    bfrangeSingle: 0,
    bfrangeArray: 0,
    rows: 0,
    maxSrcBytes: 0,
    maxDstUnits: 0,
    nonBmp: 0,
    nonWinAnsi: 0,
    dupCodes: 0,
  }
  const seen = new Set<number>()
  const dst = (hex: string) => {
    const units = hex.length / 4
    s.maxDstUnits = Math.max(s.maxDstUnits, units)
    const cp = parseInt(hex.slice(0, 4), 16)
    if (cp >= 0xd800 && cp < 0xe000) s.nonBmp++
    else if (units === 1 && !winAnsiForm(cp)) s.nonWinAnsi++
  }
  const src = (hex: string) => s.maxSrcBytes = Math.max(s.maxSrcBytes, hex.length / 2)
  const row = (code: number) => {
    if (seen.has(code)) s.dupCodes++
    seen.add(code)
    s.rows++
  }
  for (const block of blocks(cmap, "begincodespacerange", "endcodespacerange")) {
    s.codespace += [...block.matchAll(/<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>/g)].length
  }
  for (const block of blocks(cmap, "beginbfchar", "endbfchar")) {
    for (const [, a, b] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      s.bfchar++
      src(a!)
      dst(b!)
      row(parseInt(a!, 16))
    }
  }
  for (const block of blocks(cmap, "beginbfrange", "endbfrange")) {
    const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g
    for (const m of block.matchAll(re)) {
      const lo = parseInt(m[1]!, 16)
      const hi = parseInt(m[2]!, 16)
      src(m[1]!)
      if (m[4] !== undefined) {
        s.bfrangeSingle++
        dst(m[4])
        for (let c = lo; c <= hi; c++) row(c)
      } else {
        s.bfrangeArray++
        const items = [...m[5]!.matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]!)
        items.forEach(dst)
        for (let c = lo; c <= hi && c - lo < items.length; c++) row(c)
      }
    }
  }
  return s
}

/** The eight-bit projection `font.nr` reads: ASCII, Latin-1 high half, and the four 1252 codes. */
function winAnsiForm(cp: number): boolean {
  if (cp === 9 || cp === 10 || cp === 13) return true
  if (cp >= 0x20 && cp < 0x7f) return true
  if (cp >= 0xa0 && cp <= 0xff) return true
  return cp === 0x20ac || cp === 0x2019 || cp === 0x2013 || cp === 0x2014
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

function refNum(v: PdfValue | undefined): number | null {
  return v?.kind === "ref" ? v.num : null
}

function describeStream(doc: PdfDocument, v: PdfValue, allSpans: Map<number, ObjSpan[]>, num: number | null) {
  if (v.kind !== "stream") return "not a stream"
  const filter = dictGet(v, "Filter")
  const filterName = filter?.kind === "array" ? filter.items.map((i) => nameValue(i)).join("+") : nameValue(filter) ?? "none"
  const len = dictGet(v, "Length")
  const lenForm = len?.kind === "ref" ? `ref ${len.num}` : `direct ${numberValue(len)}`
  const parms = dictGet(v, "DecodeParms") ? " DecodeParms!" : ""
  let inflated = ""
  if (filterName === "FlateDecode") {
    try {
      const out = inflateSync(v.raw)
      const trace = parseDeflate(v.raw)
      const kinds = trace.blocks.map((b) => b.kind[0]).join("")
      inflated = ` raw ${v.raw.length}B -> ${out.length}B, blocks ${trace.blocks.length} (${kinds}), tokens ${trace.tokens.length}`
    } catch (e) {
      inflated = ` (inflate failed: ${(e as Error).message})`
    }
  } else {
    inflated = ` raw ${v.raw.length}B`
  }
  const span = num !== null ? allSpans.get(num)?.at(-1) : undefined
  const dictB = span ? ` dict ${span.dictBytes}B` : ""
  return `filter ${filterName}, /Length ${lenForm}${parms}${dictB}${inflated}`
}

async function survey(file: string) {
  const bytes = new Uint8Array(readFileSync(file))
  const text = latin1(bytes)
  const doc = await readPdfByXref(bytes)
  const all = spans(text)
  const version = text.slice(0, 8)
  console.log(`\n=== ${file.split("/").pop()} (${bytes.length} bytes, ${version})`)
  console.log(`xref: ${xrefForm(text)}; objects ${doc.objects.size}; ObjStm ${(text.match(/\/Type\s*\/ObjStm/g) ?? []).length}; shadowed ${JSON.stringify(doc.shadowed)}; scanFallback ${doc.usedScanFallback}; notes ${JSON.stringify(doc.notes)}`)

  const catalogEntry = [...doc.objects.entries()].find(([, v]) => nameValue(dictGet(v, "Type")) === "Catalog")
  if (!catalogEntry) {
    console.log("no catalog")
    return
  }
  const [catNum, catalog] = catalogEntry
  console.log(`catalog obj ${catNum}, dict ${all.get(catNum)?.at(-1)?.dictBytes}B; /Pages -> ${refNum(dictGet(catalog, "Pages"))}`)

  const diffNames = new Map<string, number>()
  let maxFontsPerPage = 0
  let maxRowsPerPage = 0
  let maxDepth = 0
  let pageIndex = 0

  const walk = async (ref: PdfValue | undefined, depth: number, inherited: PdfValue | undefined) => {
    const num = refNum(ref)
    const node = doc.resolve(ref)
    if (!isDict(node)) return
    maxDepth = Math.max(maxDepth, depth)
    const span = num !== null ? all.get(num)?.at(-1) : undefined
    const type = nameValue(dictGet(node, "Type"))
    const resRaw = dictGet(node, "Resources")
    const resources = doc.resolve(resRaw) ?? inherited
    const kids = doc.resolve(dictGet(node, "Kids"))
    if (kids?.kind === "array") {
      console.log(`${"  ".repeat(depth)}${type} obj ${num} dict ${span?.dictBytes}B kids ${kids.items.length} count ${numberValue(dictGet(node, "Count"))} resources ${resRaw ? (resRaw.kind === "ref" ? `ref ${resRaw.num}` : "inline") : "none"}`)
      for (const kid of kids.items) await walk(kid, depth + 1, resources)
      return
    }
    pageIndex++
    const contents = dictGet(node, "Contents")
    const resDesc = resRaw ? (resRaw.kind === "ref" ? `ref ${resRaw.num} (dict ${all.get(resRaw.num)?.at(-1)?.dictBytes}B)` : "inline") : "INHERITED"
    console.log(`${"  ".repeat(depth)}page ${pageIndex}: obj ${num} dict ${span?.dictBytes}B, resources ${resDesc}, contents ${contents?.kind === "array" ? `array x${contents.items.length}` : contents?.kind}`)
    const streams = contents?.kind === "array" ? contents.items : contents ? [contents] : []
    for (const s of streams) {
      const sv = doc.resolve(s)
      console.log(`${"  ".repeat(depth + 1)}content obj ${refNum(s)}: ${sv ? describeStream(doc, sv, all, refNum(s)) : "unresolved"}`)
    }
    const fonts = doc.resolve(dictGet(resources, "Font"))
    const fontRaw = dictGet(resources, "Font")
    if (!isDict(fonts)) {
      console.log(`${"  ".repeat(depth + 1)}no /Font`)
      return
    }
    console.log(`${"  ".repeat(depth + 1)}/Font ${fontRaw?.kind === "ref" ? `ref ${fontRaw.num} (dict ${all.get(fontRaw.num)?.at(-1)?.dictBytes}B)` : "inline"} with ${fonts.entries.size} fonts`)
    maxFontsPerPage = Math.max(maxFontsPerPage, fonts.entries.size)
    let rows = 0
    for (const [name, fref] of fonts.entries) {
      const fnum = refNum(fref)
      const font = doc.resolve(fref)
      if (!isDict(font)) {
        console.log(`${"  ".repeat(depth + 2)}/${name} -> ${fref.kind} UNRESOLVED`)
        continue
      }
      const fspan = fnum !== null ? all.get(fnum)?.at(-1) : undefined
      const subtype = nameValue(dictGet(font, "Subtype"))
      const encRaw = dictGet(font, "Encoding")
      const enc = doc.resolve(encRaw)
      let encDesc = "none"
      let diffCount = 0
      if (enc?.kind === "name") encDesc = `name /${enc.value}`
      else if (isDict(enc)) {
        const base = nameValue(dictGet(enc, "BaseEncoding"))
        const diffs = doc.resolve(dictGet(enc, "Differences"))
        const names: string[] = []
        if (diffs?.kind === "array") for (const it of diffs.items) if (it.kind === "name") names.push(it.value)
        diffCount = names.length
        for (const n of names) diffNames.set(n, (diffNames.get(n) ?? 0) + 1)
        const ednum = refNum(encRaw)
        encDesc = `dict${ednum !== null ? ` ref ${ednum} (${all.get(ednum)?.at(-1)?.dictBytes}B)` : " inline"} base ${base ?? "none"} differences ${names.length} [${names.slice(0, 12).join(" ")}${names.length > 12 ? " ..." : ""}]`
      } else if (encRaw) encDesc = `${encRaw.kind} (stream?)`
      const widths = dictGet(font, "Widths")
      const widthsDesc = widths ? (widths.kind === "ref" ? `ref ${widths.num}` : `inline x${widths.kind === "array" ? widths.items.length : "?"}`) : "none"
      const first = numberValue(doc.resolve(dictGet(font, "FirstChar")))
      const tuRaw = dictGet(font, "ToUnicode")
      const tu = doc.resolve(tuRaw)
      let tuDesc = "none"
      let fontRows = 0
      if (tu?.kind === "stream") {
        const tunum = refNum(tuRaw)
        let cmapText = ""
        const filter = nameValue(dictGet(tu, "Filter"))
        try {
          cmapText = latin1(filter === "FlateDecode" ? inflateSync(tu.raw) : tu.raw)
        } catch {}
        const st = cmapStats(cmapText)
        fontRows = st.rows
        tuDesc = `obj ${tunum}: ${describeStream(doc, tu, all, tunum)}; codespace ${st.codespace}, bfchar ${st.bfchar}, bfrange ${st.bfrangeSingle}+${st.bfrangeArray}arr, rows ${st.rows}, src<=${st.maxSrcBytes}B, dst<=${st.maxDstUnits}u, nonBMP ${st.nonBmp}, non1252 ${st.nonWinAnsi}, dup ${st.dupCodes}`
      } else if (tuRaw) tuDesc = `${tuRaw.kind} UNRESOLVED`
      let descDesc = ""
      if (subtype === "Type0") {
        const desc = doc.resolve(dictGet(font, "DescendantFonts"))
        const child = desc?.kind === "array" ? doc.resolve(desc.items[0]) : undefined
        const cnum = desc?.kind === "array" ? refNum(desc.items[0]) : null
        const c2g = dictGet(child, "CIDToGIDMap")
        descDesc = ` descendant obj ${cnum} (${cnum !== null ? all.get(cnum)?.at(-1)?.dictBytes : "?"}B) ${nameValue(dictGet(child, "Subtype"))} CIDToGIDMap ${c2g ? (c2g.kind === "name" ? `/${c2g.value}` : c2g.kind) : "none"} W ${dictGet(child, "W")?.kind ?? "none"}`
      }
      rows += fontRows + diffCount
      console.log(`${"  ".repeat(depth + 2)}/${name} obj ${fnum} dict ${fspan?.dictBytes}B ${subtype} /${nameValue(dictGet(font, "BaseFont"))}; encoding ${encDesc}; FirstChar ${first}; Widths ${widthsDesc}${descDesc}`)
      console.log(`${"  ".repeat(depth + 3)}ToUnicode ${tuDesc}`)
    }
    console.log(`${"  ".repeat(depth + 1)}rows this page (cmap expanded + differences): ${rows}`)
    maxRowsPerPage = Math.max(maxRowsPerPage, rows)
  }
  await walk(dictGet(catalog, "Pages"), 0, undefined)
  console.log(`pages ${pageIndex}, tree depth ${maxDepth}, max fonts/page ${maxFontsPerPage}, max rows/page ${maxRowsPerPage}`)
  return diffNames
}

const files = readdirSync(CORPUS).filter((f) => f.endsWith(".pdf")).sort()
const allNames = new Map<string, number>()
for (const f of files) {
  const names = await survey(join(CORPUS, f))
  for (const [n, c] of names ?? []) allNames.set(n, (allNames.get(n) ?? 0) + c)
}
console.log(`\nDifferences names across corpus (${allNames.size}): ${[...allNames.keys()].sort().join(" ")}`)
