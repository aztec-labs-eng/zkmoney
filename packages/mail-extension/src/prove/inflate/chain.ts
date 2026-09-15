/**
 * A stream cut into the links `inflate_bin` walks one at a time.
 *
 * One circuit holds `LINK_TOKENS` tokens and `LINK_BYTES` of plaintext walked; a page's content
 * stream can be more of both. `planLinks` cuts the token list into links under those bounds, each
 * entered at the cursor the last one left, reading at most `MAX_BLOCKS` block headers from the block
 * that cursor stands in. Every link holds the whole stream and the whole plaintext, publishes the
 * same two commitments over them, and verifies its predecessor's proof; the escrow verifies the last
 * link alone and reads `closed`.
 */

import { LEAF_PROOF_SIZE } from "../tree/constants"
import type { InputMap, ProvedCircuit, ProvingPort, VerificationKey } from "../tree/port"
import { toField } from "../tree/field"
import {
  contentCommit,
  fromPublicInputs,
  PAGE_STREAM_WINDOW,
  pageStreamCommit,
  type Cursor,
  type InflateClaim,
  type StreamSpan,
} from "./claim"
import type { InflateTrace } from "./trace"
import { blockInputs, fit, TooLargeError, type InflateBounds } from "./witness"

export interface LinkBounds extends InflateBounds {
  /** `LINK_BYTES`: plaintext bytes one link walks. */
  bytes: number
}

/**
 * What `packages/contracts/circuits/inflate/bin/src/main.nr` is compiled at: its five globals, and
 * `header::MAX_CL_TOKENS` from the library. `test/circuitArchive.test.ts` holds each to the compiled
 * artifact's ABI.
 */
export const LINK_BOUNDS: LinkBounds = {
  compressed: PAGE_STREAM_WINDOW,
  plaintext: 51200,
  tokens: 1280,
  bytes: 8320,
  blocks: 2,
  codeLengthTokens: 316,
}

export interface Link {
  /** Tokens `[from, to)` of the trace. */
  from: number
  to: number
  /** Block the link's cursor enters in. */
  entryBlock: number
  /** Block slots read, from `entryBlock`. */
  blocks: number
  /** Blocks with no tokens the cursor moves over after the link's last token. */
  advance: number
  /** The link closes the stream. */
  finish: boolean
  exit: Cursor
}

/** Cut a stream into links, in order, the last one finishing it. */
export function planLinks(trace: InflateTrace, bounds: LinkBounds = LINK_BOUNDS): Link[] {
  const { tokens, blocks } = trace
  if (trace.compressed.length > bounds.compressed) {
    throw new TooLargeError(`compressed: ${trace.compressed.length} exceeds ${bounds.compressed}`)
  }
  if (trace.output.length > bounds.plaintext) {
    throw new TooLargeError(`plaintext: ${trace.output.length} exceeds ${bounds.plaintext}`)
  }
  for (const block of blocks) {
    if (block.clTokens.length > bounds.codeLengthTokens) {
      throw new TooLargeError(
        `code-length tokens: ${block.clTokens.length} exceeds ${bounds.codeLengthTokens}`,
      )
    }
  }

  const links: Link[] = []
  let i = 0
  let block = 0
  let bit = blocks[0]?.dataBit ?? 0
  let pOff = 0
  for (;;) {
    const entryBlock = block
    const furthest = entryBlock + bounds.blocks - 1
    const from = i
    let bytes = 0
    let lastBlock = entryBlock
    while (i < tokens.length) {
      const token = tokens[i]!
      // The walk steps one block at a time; an empty block is crossed by advancing over it.
      if (
        token.block > furthest ||
        token.block > lastBlock + 1 ||
        i - from + 1 >= bounds.tokens ||
        bytes + token.run > bounds.bytes
      )
        break
      bytes += token.run
      lastBlock = token.block
      i++
    }
    // Blocks between the last token's and the next token's hold no tokens; the cursor moves over
    // as many as the slots read reach, so the next link enters as close to its tokens as it can.
    const next = i < tokens.length ? tokens[i]!.block : blocks.length
    let advance = 0
    while (lastBlock + advance + 1 < next && lastBlock + advance + 1 <= furthest) advance++
    if (i === from && advance === 0) {
      throw new TooLargeError(`token ${i} does not fit a link of ${bounds.bytes} bytes`)
    }
    const exitBlock = lastBlock + advance
    if (i > from) {
      const last = tokens[i - 1]!
      bit = last.bitOffset + last.bitWidth
    }
    if (advance > 0) bit = blocks[exitBlock]!.eobBit
    pOff += bytes
    const finish = i === tokens.length && blocks[exitBlock]!.final
    links.push({
      from,
      to: i,
      entryBlock,
      blocks: exitBlock - entryBlock + 1,
      advance,
      finish,
      exit: { pOff, bit, headerBit: blocks[exitBlock]!.headerBit },
    })
    block = exitBlock
    if (finish) return links
  }
}

/** `chain::LinkWitness` for one link, padded to the bounds. */
export function linkWitness(trace: InflateTrace, link: Link, bounds: LinkBounds = LINK_BOUNDS) {
  const tokens = trace.tokens.slice(link.from, link.to)
  return {
    c: fit(Array.from(trace.compressed), bounds.compressed, "compressed"),
    start_bit: trace.startBit,
    end_byte: trace.endByte,
    p: fit(Array.from(trace.output), bounds.plaintext, "plaintext"),
    p_len: trace.output.length,
    n_blocks: link.blocks,
    blocks: Array.from({ length: bounds.blocks }, (_, slot) =>
      blockInputs(
        slot < link.blocks ? trace.blocks[link.entryBlock + slot] : undefined,
        bounds.codeLengthTokens,
      ),
    ),
    n_tokens: tokens.length,
    tok_sym: fit(
      tokens.map((t) => t.sym),
      bounds.tokens,
      "tokens",
    ),
    tok_dist_sym: fit(
      tokens.map((t) => t.distSym),
      bounds.tokens,
      "tokens",
    ),
    tok_block: fit(
      tokens.map((t) => t.block - link.entryBlock),
      bounds.tokens,
      "tokens",
    ),
    advance: link.advance,
    finish: link.finish,
  }
}

const NO_CLAIM: InflateClaim = {
  compressedCommit: toField(0),
  compressedOffset: 0,
  compressedLen: 0,
  contentCommit: toField(0),
  closed: false,
  linkKey: toField(0),
  exit: { pOff: 0, bit: 0, headerBit: 0 },
}

/** An `InflateClaim` as `main`'s `prev` parameter takes it. */
export function claimInputs(claim: InflateClaim): InputMap {
  return {
    compressed_commit: claim.compressedCommit,
    compressed_offset: claim.compressedOffset,
    compressed_len: claim.compressedLen,
    content_commit: claim.contentCommit,
    closed: claim.closed,
    link_key: claim.linkKey,
    p_out: claim.exit.pOff,
    bit_out: claim.exit.bit,
    header_bit_out: claim.exit.headerBit,
  }
}

/** `inflate_bin::main`'s parameters for one link, after `prev` or as the first. */
export function linkInputs(
  trace: InflateTrace,
  link: Link,
  span: StreamSpan,
  prev: ProvedCircuit | null,
  vk: VerificationKey,
  bounds: LinkBounds = LINK_BOUNDS,
): InputMap {
  return {
    witness: linkWitness(trace, link, bounds),
    span: { offset: span.offset, len: span.len },
    has_prev: prev !== null,
    prev: claimInputs(prev ? fromPublicInputs(prev.publicInputs) : NO_CLAIM),
    prev_proof: prev ? prev.proofFields : new Array<string>(LEAF_PROOF_SIZE).fill(toField(0)),
    link_vk: vk.fields,
  }
}

/** The claim a link publishes, computed by the mirrors. */
export function expectedClaim(
  trace: InflateTrace,
  span: StreamSpan,
  link: Link,
  linkKey: string,
): InflateClaim {
  return {
    compressedCommit: toField(pageStreamCommit(trace.compressed, span.len)),
    compressedOffset: span.offset,
    compressedLen: span.len,
    contentCommit: toField(contentCommit(trace.output)),
    closed: link.finish,
    linkKey: toField(linkKey),
    exit: link.exit,
  }
}

export interface ChainProof {
  /** The last link, which is what the escrow's stream slot takes. */
  lane: ProvedCircuit
  claim: InflateClaim
  links: Link[]
  /** Every link's proof verified. */
  verifies: boolean
  ms: number
}

/** Prove a stream's links in order, each over the last. */
export async function proveChain(
  port: ProvingPort,
  trace: InflateTrace,
  span: StreamSpan,
  options: { onLink?: (link: Link, index: number, proof: ProvedCircuit) => void } = {},
): Promise<ChainProof> {
  const started = Date.now()
  const links = planLinks(trace)
  const vk = await port.vk("inflate")
  let prev: ProvedCircuit | null = null
  let verifies = true
  for (const [index, link] of links.entries()) {
    const proof = await port.prove("inflate", linkInputs(trace, link, span, prev, vk))
    verifies = (await port.verify("inflate", proof)) && verifies
    options.onLink?.(link, index, proof)
    prev = proof
  }
  const lane = prev!
  return {
    lane,
    claim: fromPublicInputs(lane.publicInputs),
    links,
    verifies,
    ms: Date.now() - started,
  }
}
