/**
 * Read-only PDF compatibility census. Inputs are local corpus directories, recursively scanned and
 * deduplicated by bytes. Stdout contains aggregate format/bound counts only, never invoice fields,
 * filenames, font names or raw parser errors. No PDF is rewritten and no proofs are generated.
 *
 * pnpm exec tsx test/objects/profile.ts <corpus directory> [another directory] > /private/summary.json
 * PROFILE_DETAILS=/private/details.json optionally retains per-hash diagnostics outside the repo.
 * The permissive xref reader is descriptive inventory only; acceptance uses the production planners.
 */
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { candidates } from "@obsidion/mail-core"
import { readPdfByXref } from "../corpus/lib/xref"
import { readPdfText } from "../../src/invoice/pdfText"
import { decodePdfStream, dictGet, isDict, nameValue, type PdfValue } from "../../src/invoice/pdfObjects"
import { planObjects } from "../../src/prove/objects/plan"
import { FILE_MAX } from "../../src/prove/objects/constants"
import { planBoundStreams, planPages } from "../../src/prove/attachment"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { inflateInputs } from "../../src/prove/inflate/witness"
import { assertTableFits, tableCommit } from "../../src/prove/page/font"
import { pdfPages, resourcesOf } from "../../src/prove/page/pdf"
import { MAX_CANDIDATES } from "../../src/prove/tree/constants"
import { MAX_PAGE_ROOTS } from "../../src/prove/tree/witness"

type Counts = Record<string, number>
export type ProfileRow = {
  hash: string
  cohorts: number[]
  bytes: number
  traits: string[]
  measures: Record<string, number>
  objectFailure: string | null
  streamFailures: string[]
  pageFailures: string[]
  joinFailures: string[]
  diagnostics: string[]
  ready: boolean
}
type Row = ProfileRow
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex")
const why = (error: unknown) => error instanceof Error ? error.message : String(error)
const count = (out: Counts, key: string) => { out[key] = (out[key] ?? 0) + 1 }
const sorted = (out: Counts) => Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : entry.isFile() && /\.pdf$/i.test(entry.name) ? [path] : []
  })
}

/** Stable, content-free buckets. Raw diagnostics are only written to the optional private report. */
function refusal(message: string): string {
  if (/objects proof hashes/.test(message)) return "file_size"
  if (/PDF.*header|begin with %PDF|no %PDF/.test(message)) return "pdf_header"
  if (/xref|cross-reference|trailer|startxref|EOF/.test(message)) return "xref_trailer"
  if (/\/Differences/.test(message)) return "font_differences"
  if (/\/ToUnicode|CMap|cmap/.test(message)) return "font_cmap"
  if (/font \d+ is \d+ bytes/.test(message)) return "font_dictionary_window"
  if (/font.*(dictionary|within)|\/Encoding/.test(message)) return "font_dictionary_window"
  if (/fonts|\/Font map|font table|glyph rows|pack to one name/.test(message)) return "font_table"
  if (/Type3|Pattern|XObject|appearance|\/AP/.test(message)) return "painting_resources"
  if (/Annots|annotation/.test(message)) return "annotations"
  if (/Contents|content stream|content's|STREAM_WINDOW|FlateDecode|predictor/.test(message)) return "content_stream"
  if (/compressed|plaintext|tokens|blocks|code-length|distance|DEFLATE|deflate|inflate/.test(message)) return "inflate_bounds_or_format"
  if (/kids|pages|page tree|pending/.test(message)) return "page_tree_bounds"
  if (/glyph|text|operators|octal escape|operand/.test(message)) return "page_text"
  if (/dictionary|within.*bytes|is \d+ bytes; the proof reads/.test(message)) return "dictionary_window"
  return "other"
}

export async function inventory(pdf: Uint8Array, row: Row): Promise<void> {
  const traits = new Set<string>()
  const measure = (key: string, value: number) => { row.measures[key] = Math.max(row.measures[key] ?? 0, value) }
  const text = Buffer.from(pdf).toString("latin1")
  const tail = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)
  traits.add(!tail ? "no_final_xref" : text.slice(Number(tail[1])).startsWith("xref") ? "final_classic_xref" : "final_xref_stream_or_other")
  // Lexical markers are deliberately named as such; they may occur in embedded files as well.
  for (const [name, pattern] of Object.entries({
    incremental_marker: /\/Prev\b/, hybrid_marker: /\/XRefStm\b/, encryption_marker: /\/Encrypt\b/,
    object_stream_marker: /\/Type\s*\/ObjStm\b/, embedded_file_marker: /\/Type\s*\/EmbeddedFile\b/,
  })) if (pattern.test(text)) traits.add(name)
  if (pdf.length > FILE_MAX) traits.add("over_file_bound")
  const document = await readPdfByXref(pdf)
  if (document.usedScanFallback) traits.add("inventory_scan_fallback")
  const pages = pdfPages(document)
  measure("pages", pages.length)
  measure("objects", document.objects.size)
  if (pages.length > MAX_PAGE_ROOTS) traits.add("over_page_bound")
  if (document.objects.size > 256) traits.add("over_object_count_bound")
  const visited = new Set<PdfValue>()
  for (const page of pages) {
    const contents = document.resolve(dictGet(page, "Contents"))
    if (contents?.kind === "array") traits.add("contents_array")
    const streams = contents?.kind === "array" ? contents.items : contents ? [contents] : []
    measure("streams_per_page", streams.length)
    for (const item of streams) {
      const stream = document.resolve(item)
      if (stream?.kind !== "stream") continue
      measure("content_compressed_bytes", stream.raw.length)
      const decoded = await decodePdfStream(stream, document)
      if (decoded) measure("content_decoded_bytes", decoded.length)
      const filter = document.resolve(dictGet(stream, "Filter"))
      if (filter?.kind === "array") traits.add("content_filter_array")
      if (!filter) traits.add("uncompressed_content")
      if (dictGet(stream, "DecodeParms")) traits.add("content_decode_parms")
      if (dictGet(stream, "Length")?.kind === "ref") traits.add("indirect_content_length")
    }
    if (dictGet(page, "Resources")?.kind === "ref") traits.add("indirect_resources")
    if (!dictGet(page, "Resources")) traits.add("inherited_resources")
    const annotsValue = dictGet(page, "Annots")
    if (annotsValue?.kind === "ref") traits.add("indirect_annotations")
    const annots = document.resolve(annotsValue)
    if (annots?.kind === "array") {
      measure("annotations_per_page", annots.items.length)
      if (!annots.items.length && annotsValue?.kind === "ref") traits.add("indirect_empty_annotations")
      if (annots.items.length && annotsValue?.kind === "ref") traits.add("indirect_nonempty_annotations")
      for (const item of annots.items) {
        if (item.kind !== "ref") traits.add("inline_annotation_dictionary")
        const annot = document.resolve(item)
        if (dictGet(annot, "AP")) traits.add("annotation_appearance")
        if (nameValue(dictGet(annot, "Subtype")) === "Link") traits.add("link_annotation")
      }
    }
    const resources = resourcesOf(document, page)
    if (dictGet(resources, "Pattern")) {
      traits.add("pattern_resources")
      const patterns = document.resolve(dictGet(resources, "Pattern"))
      if (isDict(patterns) && !patterns.entries.size) traits.add("empty_pattern_map")
      else traits.add("nonempty_or_unresolved_pattern_map")
    }
    const xobjects = document.resolve(dictGet(resources, "XObject"))
    if (isDict(xobjects)) for (const item of xobjects.entries.values()) {
      const subtype = nameValue(dictGet(document.resolve(item), "Subtype"))
      if (subtype === "Form") traits.add("form_xobjects")
      if (subtype === "Image") traits.add("image_xobjects")
    }
    if (dictGet(resources, "Font")?.kind === "ref") traits.add("indirect_font_map")
    const fonts = document.resolve(dictGet(resources, "Font"))
    if (!isDict(fonts)) continue
    measure("fonts_per_page", fonts.entries.size)
    for (const item of fonts.entries.values()) {
      const font = document.resolve(item)
      if (!isDict(font) || visited.has(font)) continue
      visited.add(font)
      const subtype = nameValue(dictGet(font, "Subtype"))
      traits.add(`font_${["Type0", "Type1", "TrueType", "Type3"].includes(subtype ?? "") ? subtype : "other"}`)
      const differences = document.resolve(dictGet(document.resolve(dictGet(font, "Encoding")), "Differences"))
      if (differences?.kind === "array") {
        traits.add("font_differences")
        measure("difference_names", differences.items.filter((item) => item.kind === "name").length)
      }
      const cmap = document.resolve(dictGet(font, "ToUnicode"))
      if (cmap?.kind === "stream") {
        traits.add("font_to_unicode")
        measure("cmap_compressed_bytes", cmap.raw.length)
        const plain = await decodePdfStream(cmap, document)
        if (plain) measure("cmap_decoded_bytes", plain.length)
      }
    }
  }
  for (const [key, cap] of Object.entries({ content_compressed_bytes: 4096, content_decoded_bytes: 24576, cmap_compressed_bytes: 1024, cmap_decoded_bytes: 1536, difference_names: 8, fonts_per_page: 4 })) {
    if ((row.measures[key] ?? 0) > cap) traits.add(`over_${key}_bound`)
  }
  row.traits = [...traits].sort()
}

/** A reader comparison is a gap diagnostic, not labelled candidate recall or payment accuracy. */
export async function readerCounts(pdf: Uint8Array, row: Row): Promise<void> {
  const read = await readPdfText(pdf)
  row.measures.reader_candidate_count = candidates(read.text).length
  row.measures.reader_unmapped_glyphs = read.unmapped
  if (row.measures.reader_candidate_count > 0 && row.measures.candidate_count === 0)
    row.traits.push("reader_money_but_no_page_candidates")
}

async function inspect(pdf: Uint8Array, hash: string, cohorts: number[]): Promise<Row> {
  const row: Row = { hash, cohorts, bytes: pdf.length, traits: [], measures: {}, objectFailure: null, streamFailures: [], pageFailures: [], joinFailures: [], diagnostics: [], ready: false }
  try { await inventory(pdf, row) } catch (error) { row.traits.push("inventory_error"); row.diagnostics.push(`inventory: ${why(error)}`) }
  let objects: Awaited<ReturnType<typeof planObjects>> | undefined
  try { objects = await planObjects(pdf) } catch (error) { row.objectFailure = refusal(why(error)); row.diagnostics.push(`objects: ${why(error)}`) }
  let streams: Awaited<ReturnType<typeof planBoundStreams>> | undefined
  try {
    streams = await planBoundStreams(pdf)
    for (const problem of streams.problems) { row.streamFailures.push(refusal(problem)); row.diagnostics.push(`streams: ${problem}`) }
    if (!streams.located.length) row.streamFailures.push("no_streams")
    if (streams.located.some(({ stream }, i) => stream.page !== i || stream.part !== 0)) row.streamFailures.push("multiple_or_missing_page_streams")
    for (const { stream } of streams.located) {
      try { inflateInputs(parseDeflate(stream.bytes)) } catch (error) { row.streamFailures.push(refusal(why(error))); row.diagnostics.push(`inflate: ${why(error)}`) }
    }
  } catch (error) { row.streamFailures.push(refusal(why(error))); row.diagnostics.push(`streams: ${why(error)}`) }
  let pages: Awaited<ReturnType<typeof planPages>> | undefined
  try {
    pages = await planPages(pdf)
    for (const problem of pages.open) { row.pageFailures.push(refusal(problem)); row.diagnostics.push(`pages: ${problem}`) }
    if (!pages.pages.length || pages.pages.length > MAX_PAGE_ROOTS) row.pageFailures.push("page_count")
    for (const page of pages.pages) assertTableFits(page.table)
    row.measures.page_leaves = pages.leafCount
    row.measures.candidate_count = pages.pages.reduce((n, page) => n + page.leaves.reduce((m, leaf) => m + leaf.candidates.length, 0), 0)
    row.measures.unmapped_glyphs = pages.pages.reduce((n, page) => n + page.leaves.reduce((m, leaf) => m + leaf.scan.unmapped, 0), 0)
    if (row.measures.unmapped_glyphs) row.pageFailures.push("unmapped_glyphs")
    if (row.measures.candidate_count > MAX_CANDIDATES) row.pageFailures.push("candidate_count")
    if (!row.measures.candidate_count) row.traits.push("no_page_money_candidates")
  } catch (error) { row.pageFailures.push(refusal(why(error))); row.diagnostics.push(`pages: ${why(error)}`) }
  if (objects && pages && streams) {
    if (objects.contents.length !== pages.pages.length || streams.located.length !== pages.pages.length) row.joinFailures.push("page_stream_count")
    try {
      if (pages.pages.some((page) => tableCommit(page.table) !== objects.fontsCommit)) row.joinFailures.push("font_commitment")
    } catch (error) { row.joinFailures.push("font_commitment_unavailable"); row.diagnostics.push(`joins: ${why(error)}`) }
  }
  row.ready = Boolean(objects && pages && streams && !row.streamFailures.length && !row.pageFailures.length && !row.joinFailures.length)
  try { await readerCounts(pdf, row) } catch (error) { row.traits.push("reader_error"); row.diagnostics.push(`reader: ${why(error)}`) }
  row.streamFailures = [...new Set(row.streamFailures)]
  row.pageFailures = [...new Set(row.pageFailures)]
  return row
}

export function summarizeProfile(rows: Row[]) {
  const traits: Counts = {}, objects: Counts = {}, streams: Counts = {}, pages: Counts = {}, joins: Counts = {}
  const measurements: Record<string, number[]> = { bytes: rows.map((row) => row.bytes) }
  for (const row of rows) {
    for (const key of row.traits) count(traits, key)
    const objectError = row.diagnostics.find((line) => line.startsWith("objects: "))
    count(objects, objectError ? refusal(objectError) : row.objectFailure ?? "planned")
    for (const key of row.streamFailures.length ? row.streamFailures : ["planned"]) count(streams, key)
    for (const key of row.pageFailures.length ? row.pageFailures : ["planned"]) count(pages, key)
    for (const key of row.joinFailures) count(joins, key)
    for (const [key, value] of Object.entries(row.measures)) (measurements[key] ??= []).push(value)
  }
  return {
    documents: rows.length,
    fingerprint: hash(rows.map((row) => row.hash).sort().join("\n")),
    allPdfPlansAgree: rows.filter((row) => row.ready).length,
    allPdfPlansAgreeWithMoneyCandidates: rows.filter((row) => row.ready && row.measures.candidate_count > 0).length,
    fileBytesAtMost: Object.fromEntries([163840, 262144, 524288, 1048576].map((cap) => [cap, rows.filter((row) => row.bytes <= cap).length])),
    objectFirstRefusal: sorted(objects), streamRefusalsOverlapping: sorted(streams), pageRefusalsOverlapping: sorted(pages), joinRefusals: sorted(joins), traits: sorted(traits),
    measurements: Object.fromEntries(Object.entries(measurements).map(([key, values]) => {
      values.sort((a, b) => a - b)
      return [key, { n: values.length, p50: values[Math.ceil(values.length * 0.5) - 1], p90: values[Math.ceil(values.length * 0.9) - 1], p95: values[Math.ceil(values.length * 0.95) - 1], max: values.at(-1) }]
    })),
  }
}

async function main() {
  const dirs = process.argv.slice(2)
  if (!dirs.length) throw new Error("Provide at least one local PDF corpus directory")
  const indexed = new Map<string, { path: string; cohorts: number[] }>()
  const counts: number[] = []
  for (const [cohort, dir] of dirs.entries()) {
    const found = files(dir)
    counts.push(found.length)
    for (const path of found) {
      const digest = hash(readFileSync(path))
      const old = indexed.get(digest)
      if (old) { if (!old.cohorts.includes(cohort)) old.cohorts.push(cohort) }
      else indexed.set(digest, { path, cohorts: [cohort] })
    }
  }
  const rows: Row[] = []
  for (const [digest, item] of indexed) {
    rows.push(await inspect(new Uint8Array(readFileSync(item.path)), digest, item.cohorts))
    if (rows.length % 25 === 0) process.stderr.write(`Profiled ${rows.length}/${indexed.size} distinct PDFs\n`)
    if (process.env.PROFILE_DETAILS) writeFileSync(process.env.PROFILE_DETAILS, JSON.stringify(rows), { mode: 0o600 })
  }
  console.log(JSON.stringify({ version: 1, measuredAt: new Date().toISOString(), kind: "planner-only; no MIME, DKIM, proof verification, field truth or settlement", unique: summarizeProfile(rows), cohorts: dirs.map((_, index) => ({ index, inputFiles: counts[index], ...summarizeProfile(rows.filter((row) => row.cohorts.includes(index))) })) }, null, 2))
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) await main()
