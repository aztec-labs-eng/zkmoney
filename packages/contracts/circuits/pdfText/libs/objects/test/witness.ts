/**
 * Build `bin/Prover.toml` for one PDF, so `nargo execute` checks the circuit against a real file.
 *
 *     cd packages/mail-extension && pnpm dlx tsx ../contracts/circuits/pdfText/libs/objects/test/witness.ts <file.pdf>
 *
 * Only what the circuit cannot derive is written: the file's bytes, the inflate witnesses of the
 * streams it reads (`packages/mail-extension/src/prove/inflate` traces them), and the per-page
 * `content_commit` the escrow pins against the page leaves, which is zero here. Everything else
 * `plan.nr` derives inside the circuit. The corpus PDFs are read at test time and never written
 * anywhere but the gitignored Prover.toml.
 */

import { readFileSync, writeFileSync } from "node:fs"
import { readPdfByXref } from "../../../../../../mail-extension/test/corpus/lib/xref"
import {
  dictGet,
  isDict,
  nameValue,
  type PdfValue,
} from "../../../../../../mail-extension/src/invoice/pdfObjects"
import { parseDeflate } from "../../../../../../mail-extension/src/prove/inflate/parse"
import { inflateInputs, type InflateBounds, type InflateInputs } from "../../../../../../mail-extension/src/prove/inflate/witness"

/**
 * The circuit's bounds, as `lib/src/document.nr` and `bin/src/main.nr` state them. Overridable
 * from the environment for a bin compiled at another profile: `FILE_MAX_LEN`, `FONTS_MAX`,
 * `CMAP_C/P/T`, `OBJSTM_C/P/T`, and `PROVER_OUT` for where the file goes.
 */
const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback)
const FILE_MAX_LEN = env("FILE_MAX_LEN", 32768)
const MAX_PAGES = 2
const FONTS_MAX = env("FONTS_MAX", 2)
const CMAP: InflateBounds = { compressed: env("CMAP_C", 64), plaintext: env("CMAP_P", 64), tokens: env("CMAP_T", 64), blocks: 1, codeLengthTokens: 316 }
const OBJSTM: InflateBounds = { compressed: env("OBJSTM_C", 64), plaintext: env("OBJSTM_P", 128), tokens: env("OBJSTM_T", 32), blocks: 1, codeLengthTokens: 316 }

const file = process.argv[2]
if (!file) throw new Error("usage: witness.ts <file.pdf>")
const bytes = new Uint8Array(readFileSync(file))
if (bytes.length > FILE_MAX_LEN) throw new Error(`${bytes.length} bytes exceeds FILE_MAX_LEN ${FILE_MAX_LEN}`)

const doc = await readPdfByXref(bytes)

/** An inflate witness of an empty zlib-wrapped stored block: what an unused slot holds. */
function idle(bounds: InflateBounds): InflateInputs {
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
    blocks: new Array(bounds.blocks).fill(0).map(() => ({ eob_bit: 56, token_count: 0, cl_token_count: 0, cl_sym: zero(bounds.codeLengthTokens) })),
    n_tokens: 0,
    tok_sym: zero(bounds.tokens),
    tok_dist_sym: zero(bounds.tokens),
    tok_block: zero(bounds.tokens),
  }
}

function traced(stream: PdfValue, bounds: InflateBounds): InflateInputs {
  if (stream.kind !== "stream") throw new Error("not a stream")
  return inflateInputs(parseDeflate(stream.raw), bounds)
}

// The object stream, if the file has one.
let objstm: InflateInputs = idle(OBJSTM)
let objstmUsed = false
for (const value of doc.objects.values()) {
  if (value.kind === "stream" && nameValue(dictGet(value, "Type")) === "ObjStm") {
    if (objstmUsed) throw new Error("more than one object stream")
    objstm = traced(value, OBJSTM)
    objstmUsed = true
  }
}

// Fonts in the order the planner meets them: the page tree in preorder, each map in dictionary order.
const catalog = [...doc.objects.values()].find((v) => nameValue(dictGet(v, "Type")) === "Catalog")
const fonts = new Map<string, number>()
const walk = (node: PdfValue | undefined, inherited: PdfValue | undefined): void => {
  if (!isDict(node)) return
  const resources = doc.resolve(dictGet(node, "Resources")) ?? inherited
  const kids = doc.resolve(dictGet(node, "Kids"))
  if (kids?.kind === "array") {
    for (const kid of kids.items) walk(doc.resolve(kid), resources)
    return
  }
  const map = doc.resolve(dictGet(resources, "Font"))
  if (!isDict(map)) return
  for (const [name, ref] of map.entries) {
    if (ref.kind === "ref") fonts.set(name, ref.num)
  }
}
walk(doc.resolve(dictGet(catalog, "Pages")), undefined)

const sorted = [...fonts.entries()]
if (sorted.length > FONTS_MAX) throw new Error(`${sorted.length} fonts exceeds FONTS_MAX ${FONTS_MAX}`)

const cmaps: InflateInputs[] = []
for (let f = 0; f < FONTS_MAX; f++) {
  const entry = sorted[f]
  const font = entry ? doc.resolve({ kind: "ref", num: entry[1] }) : undefined
  const toUnicode = doc.resolve(dictGet(font, "ToUnicode"))
  cmaps.push(toUnicode?.kind === "stream" ? traced(toUnicode, CMAP) : idle(CMAP))
  if (entry) console.log(`font /${entry[0]} obj ${entry[1]} ToUnicode ${toUnicode?.kind === "stream" ? "yes" : "no"}`)
}

// ---------------------------------------------------------------------------------- TOML

const lines: string[] = []
const q = (v: number | boolean | bigint) => `"${v}"`
const vec = (name: string, values: readonly number[]) => lines.push(`${name} = [${values.map(q).join(", ")}]`)
const scalar = (name: string, v: number | boolean | bigint) => lines.push(`${name} = ${typeof v === "boolean" ? v : q(v)}`)

function inflateTable(path: string, w: InflateInputs) {
  lines.push("", `[${path}]`)
  scalar("start_bit", w.start_bit)
  scalar("end_byte", w.end_byte)
  scalar("p_len", w.p_len)
  scalar("n_blocks", w.n_blocks)
  scalar("n_tokens", w.n_tokens)
  vec("c", w.c)
  vec("p", w.p)
  vec("tok_sym", w.tok_sym)
  vec("tok_dist_sym", w.tok_dist_sym)
  vec("tok_block", w.tok_block)
  for (const block of w.blocks) {
    lines.push("", `[[${path}.blocks]]`)
    scalar("eob_bit", block.eob_bit)
    scalar("token_count", block.token_count)
    scalar("cl_token_count", block.cl_token_count)
    vec("cl_sym", block.cl_sym)
  }
}

lines.push("[w]")
scalar("file_len", bytes.length)
scalar("objstm_used", objstmUsed)
vec("file", [...Array.from(bytes), ...new Array<number>(FILE_MAX_LEN - bytes.length).fill(0)])
vec("content_commit", new Array<number>(MAX_PAGES).fill(0))
inflateTable("w.objstm", objstm)
for (const w of cmaps) inflateTable("w.cmaps", w)
// Arrays of tables: `[[w.cmaps]]` per element.
const text = lines.join("\n").replace(/\[w\.cmaps\]/g, "[[w.cmaps]]").replace(/\[\[w\.cmaps\.blocks\]\]/g, "[[w.cmaps.blocks]]") + "\n"

const out = process.env.PROVER_OUT ?? new URL("../bin/Prover.toml", import.meta.url).pathname
writeFileSync(out, text)
console.log(`${file}: ${bytes.length} bytes, objstm ${objstmUsed}, ${sorted.length} fonts -> ${out}`)
