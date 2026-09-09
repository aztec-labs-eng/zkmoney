/**
 * How a body becomes a tree: which bytes each leaf owns, and in what order the folds run.
 *
 * Boundary placement is free — the completeness argument in `invoice_claim::boundary` says a figure
 * is owned by the chunk holding its first byte whatever the boundaries are, so moving one changes
 * nothing a verifier can see. That is why this planner can be this simple: fixed-width chunks, and
 * a pairwise sweep up the levels.
 *
 * The one shape constraint the circuit does impose is that `fold` refuses a final claim as a LEFT
 * child. Pairing adjacent items left to right and carrying an odd tail keeps the last chunk
 * rightmost at every level, so it is never anyone's left operand. `assertPlanShape` re-checks that
 * rather than leaving it to the reader.
 */

import { CHUNK_BYTES, chunkCount } from "./constants"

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

export type TreeTask =
  | { kind: "leaf"; chunk: ChunkPlan }
  /** Both refer to earlier positions in the task list. */
  | { kind: "node"; left: number; right: number }

export interface TreePlan {
  bodyLen: number
  chunks: ChunkPlan[]
  /** In execution order: a task's children are always behind it. */
  tasks: TreeTask[]
  /** The task covering the whole body — a node, or the single leaf of a body under one chunk. */
  top: number
}

export function planTree(bodyLen: number): TreePlan {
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

  const tasks: TreeTask[] = chunks.map((chunk) => ({ kind: "leaf" as const, chunk }))
  let level = chunks.map((_, i) => i)
  while (level.length > 1) {
    const next: number[] = []
    for (let i = 0; i + 1 < level.length; i += 2) {
      tasks.push({ kind: "node", left: level[i], right: level[i + 1] })
      next.push(tasks.length - 1)
    }
    // An odd tail rides up untouched, which is what keeps it rightmost.
    if (level.length % 2 === 1) next.push(level[level.length - 1])
    level = next
  }

  const plan: TreePlan = { bodyLen, chunks, tasks, top: level[0] }
  assertPlanShape(plan)
  return plan
}

/** Proofs the plan costs: one per task, plus the root over the top claim. */
export function proofCount(plan: TreePlan): number {
  return plan.tasks.length + 1
}

/**
 * The plan's own invariants, checked here so a bad tree is a thrown error rather than a fold that
 * fails after minutes of proving.
 */
export function assertPlanShape(plan: TreePlan): void {
  const covered = plan.chunks.reduce((sum, c) => sum + c.len, 0)
  if (covered !== plan.bodyLen) throw new Error("chunks do not cover the body")

  // Leaves first, in chunk order. The driver relies on it: the candidate chain and the reference
  // scanner state are only known once a leaf has been proved, so chunk i's inputs are read off
  // chunk i-1's published claim.
  plan.chunks.forEach((chunk, i) => {
    const task = plan.tasks[i]
    if (task?.kind !== "leaf" || task.chunk.index !== chunk.index) {
      throw new Error("leaves are not the first tasks, in chunk order")
    }
  })

  // Range each task covers, built the way `fold` builds it.
  const range = plan.tasks.map(() => ({ first: 0, count: 0, start: 0, len: 0, final: false }))
  plan.tasks.forEach((task, i) => {
    if (task.kind === "leaf") {
      range[i] = {
        first: task.chunk.index,
        count: 1,
        start: task.chunk.start,
        len: task.chunk.len,
        final: task.chunk.final,
      }
      return
    }
    if (task.left >= i || task.right >= i) throw new Error("a fold reads a task that has not run")
    const l = range[task.left]
    const r = range[task.right]
    if (l.final) throw new Error("a final range is somebody's left child")
    if (r.first !== l.first + l.count) throw new Error("chunk indices are not adjacent")
    if (r.start !== l.start + l.len) throw new Error("ranges are not adjacent")
    range[i] = {
      first: l.first,
      count: l.count + r.count,
      start: l.start,
      len: l.len + r.len,
      final: r.final,
    }
  })

  const top = range[plan.top]
  if (top.first !== 0 || top.start !== 0) throw new Error("the tree does not start at byte zero")
  if (top.count !== plan.chunks.length) throw new Error("the tree drops a chunk")
  if (top.len !== plan.bodyLen) throw new Error("the tree does not cover the body")
  if (!top.final) throw new Error("the tree does not reach the end of the body")
}
