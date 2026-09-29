// The pure verdict on the node's chain tips against L1's checkpoint numbers.

import type { L2Tips } from "@aztec/stdlib/block"
import type { RollupObservation } from "@obsidion/sdk"

/** A node this many checkpoints behind L1's effective pending checkpoint is reported as behind. */
export const NODE_LAG_CHECKPOINTS = 3
/** How often a booted session judges the node's chain again; each pass costs a few node and L1 reads. */
export const NODE_CHAIN_POLL_MS = 300_000
/** A disagreement is confirmed by a second pass this long after the first. */
export const CHAIN_AHEAD_CONFIRM_MS = 20_000
/** The node client has no request deadline, so a node read that runs past this counts as a failure. */
export const NODE_READ_TIMEOUT_MS = 30_000
/** The node-supplied L1 slot duration is clamped to this before it reaches the prune prediction. */
export const SLOT_SECONDS_MAX = 60
export const FINALITY_PASS_MS = 600_000

export type ChainMismatchField = "checkpointed" | "proven" | "archive"

/** The node's chain disagrees with L1 on `field`, confirmed by a second reading. */
export class ChainMismatchError extends Error {
  readonly field: ChainMismatchField
  readonly expected?: string | number
  readonly got?: string | number

  constructor({
    field,
    expected,
    got,
  }: {
    field: ChainMismatchField
    expected?: string | number
    got?: string | number
  }) {
    super(`node chain disagrees with L1 on ${field}: node ${got ?? "?"}, L1 ${expected ?? "?"}`)
    this.name = "ChainMismatchError"
    this.field = field
    this.expected = expected
    this.got = got
    Object.setPrototypeOf(this, ChainMismatchError.prototype)
  }
}

export type ChainTipsVerdict =
  | { kind: "ok" }
  | { kind: "behind"; checkpoints: number }
  | { kind: "ahead"; field: "checkpointed" | "proven"; expected: number; got: number }

export type ChainTipsLike = {
  checkpointed: { checkpoint: { number: number } }
  proven: { checkpoint: { number: number } }
}
export type ChainObservationLike = Pick<
  RollupObservation,
  "pendingCheckpoint" | "provenCheckpoint" | "effectivePendingCheckpoint"
>

/** Ahead wins over behind; the proposed tip is not compared. */
export function judgeChainTips({
  node,
  l1,
  lagThreshold,
}: {
  node: ChainTipsLike | L2Tips
  l1: ChainObservationLike
  lagThreshold: number
}): ChainTipsVerdict {
  const checkpointed = node.checkpointed.checkpoint.number
  const proven = node.proven.checkpoint.number
  if (checkpointed > l1.pendingCheckpoint) {
    return {
      kind: "ahead",
      field: "checkpointed",
      expected: l1.pendingCheckpoint,
      got: checkpointed,
    }
  }
  if (proven > l1.provenCheckpoint) {
    return { kind: "ahead", field: "proven", expected: l1.provenCheckpoint, got: proven }
  }
  const lag = l1.effectivePendingCheckpoint - checkpointed
  if (lag >= lagThreshold) return { kind: "behind", checkpoints: lag }
  return { kind: "ok" }
}

/** Lag by the raw pending checkpoint, no prune prediction: the measure the reorg gate holds on. */
export function rawLag(
  node: Pick<ChainTipsLike, "checkpointed">,
  l1: Pick<RollupObservation, "pendingCheckpoint">,
  lagThreshold: number,
): boolean {
  return l1.pendingCheckpoint - node.checkpointed.checkpoint.number >= lagThreshold
}
