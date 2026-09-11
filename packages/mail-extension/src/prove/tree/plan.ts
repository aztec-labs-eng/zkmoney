/**
 * How a body becomes leaves: which bytes each one owns, and which circuit proves them.
 *
 * Boundary placement is free — the completeness argument in `invoice_claim::boundary` says a figure
 * is owned by the chunk holding its first byte whatever the boundaries are — and so is the CHOICE OF
 * KIND, for the same kind of reason: the base64 leaf proves its own alphabet, so a range this planner
 * labels wrongly is an unprovable leaf rather than a figure nobody looked for. Both halves of this
 * planner are therefore liveness, and a bug here costs a refusal, never a wrong answer.
 *
 * What it optimises is SLOTS. The escrow verifies `MAX_INVOICE_LEAVES` leaves whatever they cost, so
 * the only thing that decides whether an invoice fits is bytes per leaf: `CHUNK_BYTES` where the
 * classifier has to look at every offset, and `B64_CHUNK_BYTES` where it provably does not.
 *
 * The escrow verifies every leaf itself, so there is nothing above this: `n` chunks cost `n` proofs
 * and no more. Nor is there a ceiling: the escrow folds the leaves a batch at a time, one call per
 * batch, so the body's length costs calls rather than refusing to fit.
 */

import { CHUNK_BYTES, chunkCount, INVOICE_BATCH } from "./constants"

export interface ChunkPlan {
  /** Position in the leaf sequence. The claim's `first_index`. */
  index: number
  /** First body byte. */
  start: number
  /** Bytes owned. A whole number of SHA blocks unless this is the last chunk. */
  len: number
  kind: ChunkKind
  /**
   * Base64 only: bytes at the chunk's head before its first quartet-aligned character, line breaks
   * among them included. The leaf decodes from there at phase zero; it cannot count the phase
   * itself, because alignment runs from the payload's first character, which is in another chunk.
   */
  headSkip?: number
}

/** `invoice_leaf_lib::base64::HEAD_SKIP_MAX`: three characters of an open quartet and a line break. */
export const HEAD_SKIP_MAX = 5

const CR = 13
const LF = 10
const isBreak = (c: number): boolean => c === CR || c === LF

/**
 * Bytes at `start` before the next quartet boundary of the base64 run it sits in.
 *
 * The phase runs from the payload's first character, which is the byte after the part's blank line.
 * Line breaks are admitted but are not payload, so they count nothing toward the phase and are
 * skipped along with the partial quartet.
 */
export function headSkipAt(body: Uint8Array, start: number): number {
  const origin = payloadOrigin(body, start)
  if (origin > start) throw new Error("base64 chunk starts before its payload")
  let phase = 0
  for (let i = origin; i < start; i++) if (!isBreak(body[i])) phase = (phase + 1) % 4
  let skip = 0
  let toSkip = (4 - phase) % 4
  while (toSkip > 0 && start + skip < body.length) {
    if (!isBreak(body[start + skip])) toSkip--
    skip++
  }
  return skip
}

/**
 * The first character of the base64 payload of the admitted run `at` sits in: the byte after the
 * run's last blank line that payload follows, or the run's first byte when it has none. A part
 * header's own `base64` word is admitted too, and is never payload.
 */
export function payloadOrigin(body: Uint8Array, at: number): number {
  let from = at
  while (from > 0 && admitted(body[from - 1])) from--
  let origin = from
  for (let i = from; i < body.length && admitted(body[i]); i++) {
    if (
      body[i] === CR &&
      body[i + 1] === LF &&
      body[i + 2] === CR &&
      body[i + 3] === LF &&
      i + 4 < body.length &&
      admitted(body[i + 4]) &&
      !isBreak(body[i + 4])
    ) {
      origin = i + 4
    }
  }
  return origin
}

export interface LeafPlan {
  bodyLen: number
  chunks: ChunkPlan[]
}

export function planLeaves(bodyLen: number): LeafPlan {
  const count = chunkCount(bodyLen)
  const chunks: ChunkPlan[] = []
  let start = 0
  let keep = null as { origin: number; spans: Span[] } | null
  while (start < body.length) {
    const run = base64Run(body, start)
    if (run > 0 && payloadOrigin(body, start) <= start) {
      // A cut inside a content stream moves back to the block before it, so the next chunk holds
      // the stream whole; a chunk shorter than a sweep's worth is not worth a slot, so it stays.
      const origin = payloadOrigin(body, start)
      if (keep?.origin !== origin) keep = { origin, spans: streamSpans(body, origin) }
      let len = run
      const cut = start + run
      const split = keep.spans.find((s) => s.start > start && s.start < cut && s.end > cut)
      if (split) {
        const back = Math.floor((split.start - start) / 64) * 64
        if (back >= CHUNK_BYTES) len = back
      }
      chunks.push({
        index: chunks.length,
        start,
        len,
        kind: "base64",
        headSkip: headSkipAt(body, start),
      })
      start += len
      continue
    }
    const len = Math.min(CHUNK_BYTES, body.length - start, sweepEnd(body, start) - start)
    const last = start + len === body.length
    chunks.push({ index: chunks.length, start, len, kind: last ? "final" : "sweep" })
    start += len
  }

  if (chunks.length > MAX_INVOICE_LEAVES) {
    throw new Error(
      `a ${body.length}-byte body needs ${chunks.length} leaves; the escrow verifies ` +
        `${MAX_INVOICE_LEAVES}. A body of up to ${MAX_BODY_BYTES} bytes fits when all but the last ` +
        `chunk is base64`,
    )
  }

  const plan: LeafPlan = { bodyLen: body.length, chunks }
  assertPlanShape(plan)
  return plan
}

/** Proofs the plan costs. One per chunk; the escrow's own proof is the transaction's. */
export function proofCount(plan: LeafPlan): number {
  return plan.chunks.length
}

/** Fold calls the escrow makes for this plan: one per set bit of the leaf count. */
export function foldCallCount(plan: LeafPlan): number {
  let bits = 0
  for (let n = plan.chunks.length; n > 0; n >>= 1) bits += n & 1
  return bits
}

/**
 * The plan's own invariants, checked here so a bad split is a thrown error rather than a deposit
 * that fails after minutes of proving.
 */
export function assertPlanShape(plan: LeafPlan): void {
  const covered = plan.chunks.reduce((sum, c) => sum + c.len, 0)
  if (covered !== plan.bodyLen) throw new Error("chunks do not cover the body")

  plan.chunks.forEach((chunk, i) => {
    if (chunk.index !== i) throw new Error("chunks are not in order")
    if (chunk.start !== (i === 0 ? 0 : plan.chunks[i - 1].start + plan.chunks[i - 1].len)) {
      throw new Error("ranges are not adjacent")
    }
    const last = i === plan.chunks.length - 1
    if ((chunk.kind === "final") !== last) throw new Error("the final chunk is not the last one")
    if (chunk.kind === "sweep") {
      if (chunk.len === 0 || chunk.len > CHUNK_BYTES || chunk.len % 64 !== 0) {
        throw new Error("interior chunk is not a whole block run")
      }
      // A short sweep is only ever the head of an attachment.
      if (chunk.len !== CHUNK_BYTES && plan.chunks[i + 1]?.kind !== "base64") {
        throw new Error("interior chunk is short with no base64 chunk after it")
      }
    }
    if (chunk.kind === "base64") {
      if (chunk.len > B64_CHUNK_BYTES)
        throw new Error("base64 chunk is longer than B64_CHUNK_BYTES")
      if (chunk.headSkip === undefined || chunk.headSkip > HEAD_SKIP_MAX)
        throw new Error("base64 chunk has no head skip, or one longer than a partial quartet")
      // Every chunk but the last hashes whole blocks, so every start offset is block-aligned too.
      if (chunk.len % 64 !== 0) throw new Error("base64 chunk is not a whole block run")
    }
  })
}
