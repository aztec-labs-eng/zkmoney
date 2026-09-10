/**
 * Witnesses for both halves of the base64/inflate join, off a real PDF.
 *
 * Picks one FlateDecode content stream out of a corpus invoice and writes two prover files: the
 * inflate bin's, over the stream tokenised, and the base64 leaf's, over the MIME form of the whole
 * PDF with that stream named as the leaf's window. Executed, the two must publish one value:
 * `decoded_commit` from the leaf, `compressed_commit` from the bin.
 *
 * zlib is the reference here, not circuit logic. The tokens are read off the bits by the walk
 * `inflate::verify` checks, and the plaintext they expand to is held against `zlib.inflateSync`.
 *
 * The corpus is local and never committed, and so are the files this writes: both land beside
 * their crate as `ProverCorpus.toml`, which each crate ignores.
 *
 *     node test/pdfStream.ts [pdf] [object number]
 *     (cd bin && aztec-nargo execute -p ProverCorpus)
 *     (cd ../invoiceTree/leaf_b64 && aztec-nargo execute -p ProverCorpus)
 */

import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"

const HERE = dirname(fileURLToPath(import.meta.url))
const CIRCUITS = resolve(HERE, "../..")
const CORPUS = resolve(CIRCUITS, "../../mail-extension/test/corpus/invoices")

// The bins' bounds. `invoice_commit::STREAM_WINDOW` and `inflate_bin`'s globals.
const C_MAX = 4096
const P_MAX = 24576
const MAX_TOKENS = 4096
const MAX_BLOCKS = 2
const MAX_CL_TOKENS = 316

// The leaf's shape. `invoice_claim::{B64_CHUNK_BYTES, boundary::*}` and `base64::HEAD_SKIP_MAX`.
const HALO_BACK = 192
const HALO_FWD = 128
const B64_CHUNK_BYTES = 13184
const B64_LEAF_WINDOW = HALO_BACK + B64_CHUNK_BYTES + HALO_FWD
const HEAD_SKIP_MAX = 5
const SHA256_IV = [
  1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225,
]
const CAND_CHAIN_SEED = "0x63616e64"
const REF_STATE_FIELDS = 8

// ---------------------------------------------------------------------------------------------
// DEFLATE, read the way the circuit checks it
// ---------------------------------------------------------------------------------------------

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
]
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
]
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

class Bits {
  pos = 0
  private readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  read(n: number): number {
    let v = 0
    for (let i = 0; i < n; i++) {
      const byte = this.bytes[this.pos >> 3]
      if (byte === undefined) throw new Error("stream ends inside a field")
      v |= ((byte >> (this.pos & 7)) & 1) << i
      this.pos++
    }
    return v
  }
  align(): void {
    this.pos = (this.pos + 7) & ~7
  }
}

/** Canonical code as RFC 1951 3.2.2 assigns it, decoded one bit at a time. */
class Code {
  private readonly counts: number[] = new Array<number>(16).fill(0)
  private readonly symbols: number[] = []
  constructor(lengths: number[]) {
    for (const l of lengths) this.counts[l]++
    this.counts[0] = 0
    for (let len = 1; len <= 15; len++) {
      for (let sym = 0; sym < lengths.length; sym++) if (lengths[sym] === len) this.symbols.push(sym)
    }
  }
  decode(bits: Bits): number {
    let code = 0
    let first = 0
    let index = 0
    for (let len = 1; len <= 15; len++) {
      code |= bits.read(1)
      const count = this.counts[len]
      if (code - first < count) return this.symbols[index + code - first]
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    throw new Error("bits match no code")
  }
}

interface Block {
  eob_bit: number
  token_count: number
  cl_token_count: number
  cl_sym: number[]
}

interface Trace {
  start_bit: number
  end_byte: number
  blocks: Block[]
  tok_sym: number[]
  tok_dist_sym: number[]
  tok_block: number[]
  out: number[]
}

function fixedLengths(): { lit: number[]; dist: number[] } {
  const lit = new Array<number>(288)
  for (let i = 0; i < 288; i++) lit[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8
  return { lit, dist: new Array<number>(30).fill(5) }
}

/** Walk a zlib stream: its header, then every block to the final one's end. */
export function trace(stream: Uint8Array): Trace {
  if ((stream[0] & 0x0f) !== 8 || ((stream[0] << 8) | stream[1]) % 31 !== 0 || stream[1] & 0x20) {
    throw new Error("not a plain zlib stream")
  }
  const bits = new Bits(stream)
  bits.pos = 16
  const t: Trace = {
    start_bit: 16,
    end_byte: 0,
    blocks: [],
    tok_sym: [],
    tok_dist_sym: [],
    tok_block: [],
    out: [],
  }

  for (;;) {
    const blockIndex = t.blocks.length
    const bfinal = bits.read(1)
    const btype = bits.read(2)
    const block: Block = { eob_bit: 0, token_count: 0, cl_token_count: 0, cl_sym: [] }

    if (btype === 0) {
      bits.align()
      const len = bits.read(16)
      const nlen = bits.read(16)
      if ((len ^ nlen) !== 0xffff) throw new Error("stored LEN and NLEN disagree")
      for (let i = 0; i < len; i++) {
        const byte = bits.read(8)
        t.out.push(byte)
        t.tok_sym.push(byte)
        t.tok_dist_sym.push(0)
        t.tok_block.push(blockIndex)
      }
      block.eob_bit = bits.pos
      block.token_count = len
    } else {
      let lengths: { lit: number[]; dist: number[] }
      if (btype === 1) {
        lengths = fixedLengths()
      } else if (btype === 2) {
        const hlit = bits.read(5) + 257
        const hdist = bits.read(5) + 1
        const hclen = bits.read(4) + 4
        const cl = new Array<number>(19).fill(0)
        for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits.read(3)
        const clCode = new Code(cl)
        const all: number[] = []
        while (all.length < hlit + hdist) {
          const sym = clCode.decode(bits)
          block.cl_sym.push(sym)
          if (sym < 16) all.push(sym)
          else if (sym === 16) {
            const n = 3 + bits.read(2)
            for (let i = 0; i < n; i++) all.push(all[all.length - 1])
          } else if (sym === 17) {
            const n = 3 + bits.read(3)
            for (let i = 0; i < n; i++) all.push(0)
          } else {
            const n = 11 + bits.read(7)
            for (let i = 0; i < n; i++) all.push(0)
          }
        }
        if (all.length !== hlit + hdist) throw new Error("code lengths overrun the alphabet")
        block.cl_token_count = block.cl_sym.length
        lengths = { lit: all.slice(0, hlit), dist: all.slice(hlit) }
      } else {
        throw new Error("reserved block type")
      }
      const lit = new Code(lengths.lit)
      const dist = new Code(lengths.dist)
      for (;;) {
        const at = bits.pos
        const sym = lit.decode(bits)
        if (sym === 256) {
          block.eob_bit = at
          break
        }
        block.token_count++
        t.tok_block.push(blockIndex)
        t.tok_sym.push(sym)
        if (sym < 256) {
          t.tok_dist_sym.push(0)
          t.out.push(sym)
          continue
        }
        const run = LEN_BASE[sym - 257] + bits.read(LEN_EXTRA[sym - 257])
        const dsym = dist.decode(bits)
        const distance = DIST_BASE[dsym] + bits.read(DIST_EXTRA[dsym])
        t.tok_dist_sym.push(dsym)
        for (let i = 0; i < run; i++) t.out.push(t.out[t.out.length - distance])
      }
    }
    t.blocks.push(block)
    if (bfinal) break
  }

  const endBit = bits.pos
  t.end_byte = (endBit + 7) >> 3
  const pad = bits.read(t.end_byte * 8 - endBit)
  if (pad !== 0) throw new Error("pad bits after the last block are not zero")
  return t
}

function pad<T>(values: readonly T[], size: number, fill: T, what: string): T[] {
  if (values.length > size) throw new Error(`${what}: ${values.length} exceeds ${size}`)
  return [...values, ...new Array<T>(size - values.length).fill(fill)]
}

function inflateInputs(stream: Uint8Array, offset: number): Record<string, unknown> {
  const t = trace(stream)
  const reference = zlib.inflateSync(stream)
  if (Buffer.compare(reference, Buffer.from(t.out)) !== 0) throw new Error("walk disagrees with zlib")
  if (t.tok_sym.length >= MAX_TOKENS) throw new Error(`tokens: ${t.tok_sym.length} leaves no padding slot`)
  const idle = { eob_bit: 0, token_count: 0, cl_token_count: 0, cl_sym: pad([], MAX_CL_TOKENS, 0, "cl") }
  const blocks = pad(
    t.blocks.map((b) => ({ ...b, cl_sym: pad(b.cl_sym, MAX_CL_TOKENS, 0, "code-length tokens") })),
    MAX_BLOCKS,
    idle,
    "blocks",
  )
  return {
    witness: {
      c: pad(Array.from(stream), C_MAX, 0, "compressed"),
      start_bit: t.start_bit,
      end_byte: t.end_byte,
      p: pad(t.out, P_MAX, 0, "plaintext"),
      p_len: t.out.length,
      n_blocks: t.blocks.length,
      blocks,
      n_tokens: t.tok_sym.length,
      tok_sym: pad(t.tok_sym, MAX_TOKENS, 0, "tokens"),
      tok_dist_sym: pad(t.tok_dist_sym, MAX_TOKENS, 0, "tokens"),
      tok_block: pad(t.tok_block, MAX_TOKENS, 0, "tokens"),
    },
    span: { offset, len: stream.length },
  }
}

// ---------------------------------------------------------------------------------------------
// the PDF, and the MIME body it travels in
// ---------------------------------------------------------------------------------------------

interface Stream {
  object: number
  start: number
  bytes: Uint8Array
}

/** Every FlateDecode stream that draws text, by object number. */
function contentStreams(pdf: Buffer): Stream[] {
  const text = pdf.toString("latin1")
  const head = /(\d+) (\d+) obj\s*<<([\s\S]*?)>>\s*stream(\r\n|\n)/g
  const out: Stream[] = []
  for (let m = head.exec(text); m; m = head.exec(text)) {
    if (!/\/FlateDecode/.test(m[3])) continue
    const length = /\/Length (\d+)( 0 R)?/.exec(m[3])
    if (!length) continue
    let len = Number(length[1])
    if (length[2]) {
      const indirect = new RegExp(`(?:^|\\s)${length[1]} 0 obj\\s*(\\d+)`).exec(text)
      if (!indirect) continue
      len = Number(indirect[1])
    }
    const start = m.index + m[0].length
    const bytes = pdf.subarray(start, start + len)
    let plain: Buffer
    try {
      plain = zlib.inflateSync(bytes)
    } catch {
      continue
    }
    if (!/\bBT\b/.test(plain.toString("latin1"))) continue
    out.push({ object: Number(m[1]), start, bytes })
  }
  return out
}

const ADMITTED = (c: number) =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47 || c === 13 || c === 10

/** The PDF as a MIME body: a text part, then the attachment base64 at 76 columns with CRLF. */
function mimeBody(pdf: Buffer): { body: Uint8Array; payloadAt: number } {
  const preamble =
    "Please find the invoice attached.\r\n\r\n--=_boundary\r\n" +
    'Content-Type: application/pdf; name="invoice.pdf"\r\nContent-Transfer-Encoding: base64\r\n' +
    'Content-Disposition: attachment; filename="invoice.pdf"\r\n\r\n'
  const lines = pdf.toString("base64").match(/.{1,76}/g) ?? []
  const body = Buffer.from(preamble + lines.join("\r\n") + "\r\n--=_boundary--\r\n", "latin1")
  return { body: new Uint8Array(body), payloadAt: preamble.length }
}

/** Body offset of the payload's `k`th character, line breaks counted. */
const charAt = (payloadAt: number, k: number) => payloadAt + k + 2 * Math.floor(k / 76)

function leafInputs(pdf: Buffer, stream: Stream): { map: Record<string, unknown>; offset: number } {
  const { body, payloadAt } = mimeBody(pdf)
  const firstQuartet = Math.floor(stream.start / 3)
  const endQuartet = Math.ceil((stream.start + stream.bytes.length) / 3)

  // A block-aligned start a little before the stream's first quartet, then the skip that reaches
  // the first quartet-aligned character at or after it.
  const start = Math.floor((charAt(payloadAt, 4 * firstQuartet) - 8) / 64) * 64
  let k = 0
  while (charAt(payloadAt, k) < start) k++
  const aligned = k + ((4 - (k % 4)) % 4)
  const headSkip = charAt(payloadAt, aligned) - start
  if (headSkip > HEAD_SKIP_MAX) throw new Error(`head skip ${headSkip} exceeds HEAD_SKIP_MAX`)

  const lastChar = charAt(payloadAt, 4 * endQuartet - 1)
  let byteLen = Math.ceil((lastChar + 1 - start) / 64) * 64
  if (byteLen > B64_CHUNK_BYTES) throw new Error(`the stream needs ${byteLen} bytes of chunk`)
  const admittedTo = (end: number) => {
    for (let i = start; i < end; i++) if (!ADMITTED(body[i])) return false
    return true
  }
  if (!admittedTo(start + byteLen + HALO_FWD)) throw new Error("the stream's chunk is not all admitted")
  // Then as wide as the payload allows, the way the planner cuts.
  while (byteLen + 64 <= B64_CHUNK_BYTES && admittedTo(start + byteLen + 64 + HALO_FWD)) byteLen += 64

  // The reference decode: complete quartets from the aligned character to the chunk's end.
  const decodedFrom = 3 * (aligned / 4)
  const chars: number[] = []
  for (let i = start + headSkip; i < start + byteLen; i++) {
    if (body[i] !== 13 && body[i] !== 10) chars.push(body[i])
  }
  const decoded = Buffer.from(String.fromCharCode(...chars.slice(0, chars.length - (chars.length % 4))), "base64")
  if (Buffer.compare(decoded, pdf.subarray(decodedFrom, decodedFrom + decoded.length)) !== 0) {
    throw new Error("the reference decode is not the file's bytes")
  }
  const offset = stream.start - decodedFrom
  if (offset + stream.bytes.length > decoded.length) throw new Error("the stream is not inside the decode")

  const window = new Uint8Array(B64_LEAF_WINDOW).fill(65)
  for (let i = 0; i < HALO_BACK + byteLen + HALO_FWD; i++) {
    const at = start - HALO_BACK + i
    window[i] = at >= 0 && at < body.length ? body[at] : 0
  }

  return {
    offset,
    map: {
      witness: {
        window: Array.from(window),
        first_index: 1,
        start_offset: start,
        byte_len: byteLen,
        sha_state_in: SHA256_IV,
        cand_chain_in: CAND_CHAIN_SEED,
        ref_state_in: new Array<number>(REF_STATE_FIELDS).fill(0),
        inflate_bit_in: 0,
        head_skip: headSkip,
        decoded_offset: offset,
        decoded_len: stream.bytes.length,
      },
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Prover.toml, as noirc_abi reads it
// ---------------------------------------------------------------------------------------------

const quote = (v: unknown) => `"${String(v)}"`

function toml(map: Record<string, unknown>, path: string[] = []): string {
  const scalars: string[] = []
  const tables: string[] = []
  for (const [key, value] of Object.entries(map)) {
    if (Array.isArray(value) && value.length > 0 && typeof value[0] === "object") {
      for (const row of value as Record<string, unknown>[]) {
        tables.push(`[[${[...path, key].join(".")}]]\n${toml(row)}`)
      }
    } else if (Array.isArray(value)) {
      scalars.push(`${key} = [${value.map(quote).join(", ")}]`)
    } else if (value !== null && typeof value === "object") {
      tables.push(toml(value as Record<string, unknown>, [...path, key]))
    } else {
      scalars.push(`${key} = ${quote(value)}`)
    }
  }
  const header = path.length === 0 ? "" : `[${path.join(".")}]\n`
  return `${header}${scalars.join("\n")}${scalars.length > 0 ? "\n" : ""}${tables.join("")}`
}

function main(): void {
  const [file = "c6e23ad5-Telcom_Invoice_SINTN0080527.pdf", objectArg] = process.argv.slice(2)
  const pdf = readFileSync(file.includes("/") ? file : join(CORPUS, file))
  const streams = contentStreams(pdf)
  if (streams.length === 0) throw new Error("no FlateDecode content stream draws text")
  const stream = objectArg
    ? streams.find((s) => s.object === Number(objectArg))
    : streams.reduce((a, b) => (b.bytes.length < a.bytes.length ? b : a))
  if (!stream) throw new Error(`object ${objectArg} is not a content stream`)

  const leaf = leafInputs(pdf, stream)
  const bin = inflateInputs(stream.bytes, leaf.offset)
  const plain = zlib.inflateSync(stream.bytes)

  writeFileSync(join(CIRCUITS, "inflate/bin/ProverCorpus.toml"), toml(bin))
  writeFileSync(join(CIRCUITS, "invoiceTree/leaf_b64/ProverCorpus.toml"), toml(leaf.map))

  const w = leaf.map.witness as Record<string, number>
  console.log(
    `object ${stream.object}: ${stream.bytes.length} compressed bytes at PDF offset ${stream.start}, ` +
      `${plain.length} plaintext bytes, ${(bin.witness as Record<string, number>).n_tokens} tokens, ` +
      `${(bin.witness as Record<string, number>).n_blocks} block(s)`,
  )
  console.log(
    `leaf: chunk at body offset ${w.start_offset}, ${w.byte_len} bytes, head skip ${w.head_skip}, ` +
      `window at decoded offset ${w.decoded_offset} for ${w.decoded_len}`,
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
