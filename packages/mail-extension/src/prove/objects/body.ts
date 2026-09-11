/**
 * What the body's base64 leaves absorb, mirrored: the attachment's own chain.
 *
 * A bound base64 leaf decodes its chunk's complete quartets and absorbs them into
 * `invoice_commit::file_absorb`, carrying the partial pack across the seam, so the state is a
 * function of the attachment's bytes and not of where the body was cut. This is that walk on this
 * side: it says what the leaves cover, which the escrow holds to the objects root's `file_len`, and
 * `coverage` names what no leaf decodes today — the quartet a chunk boundary splits, and the run's
 * padded tail, which sits in the final leaf and is swept rather than decoded.
 */

import { HALO_BACK } from "../tree/constants"
import { decodedLength, decodedOrigin } from "../tree/decoded"
import { type ChunkPlan, type LeafPlan, payloadOrigin } from "../tree/plan"
import { FILE_SEED } from "./constants"
import { type Carry, fileAbsorb, fileFlush, fileSponge, NO_CARRY } from "./state"

const isBreak = (c: number): boolean => c === 13 || c === 10

/** The chunk's payload characters from its head skip on, line breaks dropped. */
function characters(body: Uint8Array, from: number, to: number): string {
  let out = ""
  for (let i = from; i < to; i++) {
    const c = body[i]
    if (c !== undefined && !isBreak(c)) out += String.fromCharCode(c)
  }
  return out
}

const bytesOf = (chars: string): Uint8Array => Uint8Array.from(atob(chars), (c) => c.charCodeAt(0))

/**
 * How far back into a chunk's back halo the payload characters no earlier leaf absorbed begin.
 *
 * A chunk starts on a block boundary, not the payload's, so the characters between the two sit in
 * the leaf before it — which decodes nothing, or stops at its last whole quartet. The bound leaf
 * reads them out of its back halo, which `fold` holds to the previous chunk's tail.
 */
export function backSpan(body: Uint8Array, plan: LeafPlan, chunk: ChunkPlan): number {
  const before = plan.chunks.filter((c) => c.kind === "base64" && c.index < chunk.index)
  const from = before.length === 0 ? payloadOrigin(body, chunk.start) : lastQuartetEnd(body, before[before.length - 1]!)
  const span = chunk.start - from
  if (span < 0) return 0
  if (span > HALO_BACK) throw new Error(`chunk ${chunk.index} strands ${span} characters, past its back halo`)
  return span
}

/** Where a chunk's last whole quartet ends, which is the first byte no leaf has absorbed. */
function lastQuartetEnd(body: Uint8Array, chunk: ChunkPlan): number {
  const start = chunk.start + (chunk.headSkip ?? 0)
  const end = chunk.start + chunk.len
  let seen = 0
  let at = start
  for (let i = start; i < end; i++) {
    if (!isBreak(body[i]!)) {
      seen++
      if (seen % 4 === 0) at = i + 1
    }
  }
  return at
}

/**
 * The bytes a bound leaf absorbs: the payload stranded before its chunk, and its own whole quartets.
 *
 * The stranded run ends where the quartet the chunk's own head skip completes ends, so the leaf
 * absorbs the quartet a block boundary split rather than leaving it to neither side.
 */
export function chunkBytes(body: Uint8Array, chunk: ChunkPlan, plan?: LeafPlan): Uint8Array {
  const skip = chunk.headSkip ?? 0
  const own = characters(body, chunk.start + skip, chunk.start + chunk.len)
  const whole = own.slice(0, Math.floor(own.length / 4) * 4)
  if (!plan) return bytesOf(whole)
  const span = backSpan(body, plan, chunk)
  const back = characters(body, chunk.start - span, chunk.start + skip)
  if (back.length % 4 !== 0) throw new Error(`chunk ${chunk.index}'s stranded run is not whole quartets`)
  return bytesOf(back + whole)
}

export interface BodyChain {
  state: bigint
  carry: Carry
  /** Attachment bytes the leaves absorbed. */
  count: number
  /** The state the escrow compares, once the last partial pack is absorbed. */
  flushed: bigint
}

/** The chain the body's bound base64 leaves leave behind, in chunk order. */
export function bodyChain(body: Uint8Array, plan: LeafPlan): BodyChain {
  let state = FILE_SEED
  let carry = NO_CARRY
  let count = 0
  for (const chunk of plan.chunks) {
    if (chunk.kind !== "base64") continue
    const bytes = chunkBytes(body, chunk, plan)
    ;[state, carry] = fileAbsorb(state, carry, bytes, bytes.length)
    count += bytes.length
  }
  return { state, carry, count, flushed: fileFlush(state, carry) }
}

export interface Coverage {
  /** Bytes of the attachment the leaves absorb. */
  covered: number
  /** Bytes the attachment has. */
  attachment: number
  /** Bytes no leaf decodes: the quartets chunk edges split, and the run's padded tail. */
  missed: number
  /** Whether the chain is the whole attachment, which is what `join_attachment_bound` requires. */
  whole: boolean
}

/**
 * What the chain covers against what the file holds. The escrow refuses anything but `whole`, so a
 * gap here is a deposit that does not go through rather than a proof over bytes nobody signed.
 */
export function coverage(body: Uint8Array, plan: LeafPlan, attachment: Uint8Array): Coverage {
  const chain = bodyChain(body, plan)
  return {
    covered: chain.count,
    attachment: attachment.length,
    missed: attachment.length - chain.count,
    whole: chain.count === attachment.length && chain.flushed === fileSponge(attachment, FILE_SEED),
  }
}

/** Where each base64 chunk's decoded bytes start in the attachment, for reporting a gap's shape. */
export function seams(body: Uint8Array, plan: LeafPlan): { chunk: number; origin: number; held: number }[] {
  return plan.chunks
    .filter((chunk) => chunk.kind === "base64")
    .map((chunk) => ({
      chunk: chunk.index,
      origin: decodedOrigin(body, chunk),
      held: decodedLength(body, chunk),
    }))
}
