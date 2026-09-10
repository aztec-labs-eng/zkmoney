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
}

export interface LeafPlan {
  bodyLen: number
  chunks: ChunkPlan[]
}

export function planLeaves(bodyLen: number): LeafPlan {
  const count = chunkCount(bodyLen)
  const chunks: ChunkPlan[] = []
  let start = 0
  while (start < body.length) {
    const run = base64Run(body, start)
    if (run > 0) {
      chunks.push({ index: chunks.length, start, len: run, kind: "base64" })
      start += run
      continue
    }
    const len = Math.min(CHUNK_BYTES, body.length - start)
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

/** Fold calls the escrow makes for this plan. The last one is short unless the count divides. */
export function batchCount(plan: LeafPlan): number {
  return Math.ceil(plan.chunks.length / INVOICE_BATCH)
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
    if (chunk.kind === "sweep" && chunk.len !== CHUNK_BYTES) {
      throw new Error("interior chunk is not full")
    }
    if (chunk.kind === "base64") {
      if (chunk.len > B64_CHUNK_BYTES)
        throw new Error("base64 chunk is longer than B64_CHUNK_BYTES")
      // Every chunk but the last hashes whole blocks, so every start offset is block-aligned too.
      if (chunk.len % 64 !== 0) throw new Error("base64 chunk is not a whole block run")
    }
  })
}
