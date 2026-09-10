/**
 * How a body becomes leaves: which bytes each one owns.
 *
 * Boundary placement is free — the completeness argument in `invoice_claim::boundary` says a figure
 * is owned by the chunk holding its first byte whatever the boundaries are, so moving one changes
 * nothing a verifier can see. That is why this planner can be this simple: fixed-width chunks, in
 * order, and the last one short.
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
  /** Bytes owned. `CHUNK_BYTES` for every chunk but the last. */
  len: number
  /** Ends at the body's last byte, so it finalises the hash. Decides which leaf circuit runs. */
  final: boolean
}

export interface LeafPlan {
  bodyLen: number
  chunks: ChunkPlan[]
}

export function planLeaves(bodyLen: number): LeafPlan {
  const count = chunkCount(bodyLen)
  const chunks: ChunkPlan[] = []
  for (let i = 0; i < count; i++) {
    const start = i * CHUNK_BYTES
    chunks.push({
      index: i,
      start,
      len: Math.min(CHUNK_BYTES, bodyLen - start),
      final: i === count - 1,
    })
  }

  const plan: LeafPlan = { bodyLen, chunks }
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
    if (chunk.final !== (i === plan.chunks.length - 1)) {
      throw new Error("the final chunk is not the last one")
    }
    if (!chunk.final && chunk.len !== CHUNK_BYTES) throw new Error("interior chunk is not full")
  })
}
