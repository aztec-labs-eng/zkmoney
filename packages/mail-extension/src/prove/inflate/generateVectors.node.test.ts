/**
 * Rewrite the circuit's `#[test]` vectors from streams zlib actually produces.
 *
 * Not part of the default run, because it writes into another package. Run it after changing the
 * witness shape, then `nargo fmt` the result:
 *
 *     PROVE=1 npx vitest run src/prove/inflate/generateVectors.node.test.ts
 *
 * The plaintexts are invented. The corpus PDFs carry real bank details and are input to the
 * differential tests only, never to anything committed.
 */

import { it } from "vitest"

import { createDeflateRaw, constants, deflateRawSync, deflateSync } from "node:zlib"
import { writeFileSync } from "node:fs"
import { parseDeflate } from "./parse"
import { inflateInputs, proverToml } from "./witness"
import type { InflateTrace } from "./trace"

const CRATE = new URL("../../../../contracts/circuits/inflate/", import.meta.url).pathname
const VECTORS = `${CRATE}lib/src/tests/vectors.nr`
const PROVER = `${CRATE}bin/Prover.toml`

/** Deflate `chunks` with zlib's sync-flush marker between them, which is an empty stored block. */
function flushed(chunks: Buffer[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const deflate = createDeflateRaw({ level: 9 })
    const out: Buffer[] = []
    deflate.on("data", (chunk) => out.push(chunk))
    deflate.on("end", () => resolve(Buffer.concat(out)))
    deflate.on("error", reject)
    for (const chunk of chunks.slice(0, -1)) {
      if (chunk.length > 0) deflate.write(chunk)
      deflate.flush(constants.Z_SYNC_FLUSH)
    }
    deflate.end(chunks[chunks.length - 1])
  })
}

const u8 = (v: readonly number[]) => `[${v.join(", ")}]`

function vector(name: string, doc: string, trace: InflateTrace, slots: number): string {
  const blocks = trace.blocks.map(
    (b) =>
      `        BlockWitness {\n` +
      `            eob_bit: ${b.eobBit},\n` +
      `            token_count: ${b.tokenCount},\n` +
      `            cl_token_count: ${b.clTokens.length},\n` +
      `            cl_sym: code_lengths(${u8(b.clTokens.map((t) => t.sym))}),\n` +
      `        },`,
  )
  const pad = "        idle(),"
  const rows = [...blocks, ...new Array(slots - blocks.length).fill(pad)].join("\n")
  return (
    `/// ${doc}\n` +
    `pub fn ${name}() -> Witness {\n` +
    `    InflateWitness {\n` +
    `        c: compressed(${u8(Array.from(trace.compressed))}),\n` +
    `        start_bit: ${trace.startBit},\n` +
    `        end_byte: ${trace.endByte},\n` +
    `        p: plaintext(${u8(Array.from(trace.output))}),\n` +
    `        p_len: ${trace.output.length},\n` +
    `        n_blocks: ${trace.blocks.length},\n` +
    `        blocks: [\n${rows}\n        ],\n` +
    `        n_tokens: ${trace.tokens.length},\n` +
    `        tok_sym: per_token(${u8(trace.tokens.map((t) => t.sym))}),\n` +
    `        tok_dist_sym: per_token(${u8(trace.tokens.map((t) => t.distSym))}),\n` +
    `        tok_block: per_token(${u8(trace.tokens.map((t) => t.block))}),\n` +
    `    }\n}\n`
  )
}

it("rewrites the circuit's test vectors", async () => {
  const lines: string[] = []
  for (let i = 0; i < 22; i++) {
    lines.push(
      `Line ${i + 1}: item ${(i * 37) % 91} qty ${i % 7} at EUR ${i * 13}.${(i * 7) % 100} net`,
    )
  }
  const invoice = Buffer.from(lines.join("\n") + "\nInvoice total EUR 1.234,56 due 2026-09-30\n")
  const cases: [string, string, Uint8Array][] = [
    [
      "dynamic_invoice_text",
      "A dynamic block: its own code lengths are Huffman coded, so the header is checked twice over.",
      new Uint8Array(deflateRawSync(invoice, { level: 9 })),
    ],
    [
      "zlib_wrapped",
      "The same stream inside a zlib wrapper, whose header and adler32 sit outside the DEFLATE range.",
      new Uint8Array(deflateSync(invoice, { level: 9 })),
    ],
    [
      "fixed_block",
      "A fixed block, whose tables are RFC 1951 3.2.6 rather than anything on the wire.",
      new Uint8Array(deflateRawSync(Buffer.from("abcabcabcabcabcabc"), { strategy: 4 })),
    ],
    [
      "stored_block",
      "A stored block: a length-prefixed raw copy, read with the identity eight-bit code.",
      new Uint8Array(deflateRawSync(Buffer.from("stored, not coded"), { level: 0 })),
    ],
    [
      "long_match",
      "A run long enough to reach the 258-byte length symbol, which carries no extra bits.",
      new Uint8Array(deflateRawSync(Buffer.alloc(300, 0x41), { level: 9 })),
    ],
    [
      "one_literal",
      "One byte, which zlib spends a whole fixed block on.",
      new Uint8Array(deflateRawSync(Buffer.from("a"), { level: 9 })),
    ],
    [
      "flushed_pair",
      "Two blocks with zlib's sync-flush marker between them, which is an empty stored block.",
      new Uint8Array(
        await flushed([
          Buffer.from("first half, first half, "),
          Buffer.from("second half, second half"),
        ]),
      ),
    ],
    [
      "empty_block_first",
      "A stream flushed before anything was written, so its first block owns no tokens at all.",
      new Uint8Array(
        await flushed([Buffer.alloc(0), Buffer.from("all of it comes after the marker")]),
      ),
    ],
  ]

  const traces = cases.map(([n, d, b]) => [n, d, parseDeflate(b)] as const)
  const bounds = {
    c: Math.max(...traces.map(([, , t]) => t.compressed.length)),
    p: Math.max(...traces.map(([, , t]) => t.output.length)),
    t: Math.max(...traces.map(([, , t]) => t.tokens.length)) + 1,
    b: Math.max(...traces.map(([, , t]) => t.blocks.length)),
  }
  console.log("bounds", JSON.stringify(bounds))
  for (const [n, , t] of traces) {
    console.log(
      n,
      "c",
      t.compressed.length,
      "p",
      t.output.length,
      "blocks",
      t.blocks.map((x) => x.kind).join("+"),
      "tokens",
      t.tokens.length,
    )
  }

  const head = `//! Vectors over real zlib output, one per shape the format allows.
//!
//! Generated from streams zlib actually produced, so the bit offsets, the code lengths and the
//! repeat symbols in the header are the ones on a real wire rather than ones written by hand to
//! suit the circuit. The plaintexts are invented; nothing here comes from the invoice corpus.
//!
//! Sized small on purpose. \`verify\` takes its bounds as generics, and a test that compiled the
//! measurement circuit's would take minutes per case.

use crate::header::{BlockWitness, MAX_CL_TOKENS};
use crate::{InflateWitness, verify};

global C: u32 = ${bounds.c};
global P: u32 = ${bounds.p};
global T: u32 = ${bounds.t};
global B: u32 = ${bounds.b};

pub type Witness = InflateWitness<C, P, T, B>;

/// Copy a vector's real entries into the full-width arrays the circuit takes.
fn compressed<let S: u32>(short: [u8; S]) -> [u8; C] {
    let mut out: [u8; C] = [0; C];
    for i in 0..S {
        out[i] = short[i];
    }
    out
}

fn plaintext<let S: u32>(short: [u8; S]) -> [u8; P] {
    let mut out: [u8; P] = [0; P];
    for i in 0..S {
        out[i] = short[i];
    }
    out
}

fn per_token<let S: u32>(short: [u32; S]) -> [u32; T] {
    let mut out: [u32; T] = [0; T];
    for i in 0..S {
        out[i] = short[i];
    }
    out
}

fn code_lengths<let S: u32>(short: [u32; S]) -> [u32; MAX_CL_TOKENS] {
    let mut out: [u32; MAX_CL_TOKENS] = [0; MAX_CL_TOKENS];
    for i in 0..S {
        out[i] = short[i];
    }
    out
}

/// A block slot past the stream's last. Never checked, but still read, so it holds real indices.
fn idle() -> BlockWitness {
    BlockWitness { eob_bit: 0, token_count: 0, cl_token_count: 0, cl_sym: [0; MAX_CL_TOKENS] }
}
`

  const bodies = traces.map(([n, d, t]) => vector(n, d, t, bounds.b)).join("\n")
  const tests = traces
    .map(([n]) => `#[test]\nfn ${n}_inflates() {\n    verify(${n}());\n}\n`)
    .join("\n")
  writeFileSync(VECTORS, `${head}\n${bodies}\n${tests}`)
  console.log("wrote", VECTORS)

  // The harness's own input, so `nargo execute` in bin/ runs without a witness having to be built
  // first. Synthetic, like everything else committed here.
  const harness = parseDeflate(
    new Uint8Array(deflateSync(Buffer.from(lines.join("\n")), { level: 9 })),
  )
  // The bin's span: the stream at the attachment's first byte, header, DEFLATE data and adler32.
  writeFileSync(PROVER, proverToml(inflateInputs(harness), { offset: 0, len: harness.endByte + 4 }))
  console.log("wrote", PROVER, "for", harness.output.length, "plaintext bytes")
})
