/**
 * The objects lane, proved: its leaves abreast, adjacent steps joined pairwise by `objects_node`
 * until two remain, and those closed by `objects`, the one proof the escrow verifies.
 *
 * A node starts the moment its two children are proved, so the fold runs behind the leaves rather
 * than after them. Every proof is verified here: a recursive verification defers its pairing check,
 * so a child that does not verify would surface only in the escrow's own proof.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { limiter } from "../limiter"
import { toField } from "../tree/field"
import type { CircuitId, ProvedCircuit, ProvingPort, VerificationKey } from "../tree/port"
import { OBJECTS_STEP_CIRCUITS } from "./constants"
import type { ObjectsPlan } from "./plan"
import { stateInputs } from "./state"

export interface ObjectsProof {
  /** The root's public inputs, `[fonts_commit, pages_commit, file_commit, file_len]`, and its proof. */
  publicInputs: string[]
  proofFields: string[]
  fontsCommit: string
  pagesCommit: string
  /** The file the walk read, as the body's decoded chain publishes it, and how long it is. */
  fileCommit: string
  fileLen: number
  leafCount: number
  nodeCount: number
  /** Seams that did not close. Empty means every step chains and the root publishes the plan's claim. */
  open: string[]
  ms: number
}

export interface ObjectsNote {
  circuit: CircuitId
  executeMs: number
  proveMs: number
}

export interface ObjectsOptions {
  /** Proofs the port takes at once. */
  concurrency?: number
  onProof?: (note: ObjectsNote) => void
}

interface Proved {
  step: bigint[]
  proofFields: string[]
  vk: VerificationKey
}

const stepInputs = (step: bigint[]) => ({
  state_in: toField(step[0]!),
  state_out: toField(step[1]!),
  keys_commit: toField(step[2]!),
})

/** How many node proofs a walk of `leaves` folds through before the root takes the last two. */
export function objectsNodes(leaves: number): number {
  let nodes = 0
  for (let n = leaves; n > 2; n = Math.ceil(n / 2)) nodes += Math.floor(n / 2)
  return nodes
}

export async function proveObjects(
  port: ProvingPort,
  plan: ObjectsPlan,
  options: ObjectsOptions = {},
): Promise<ObjectsProof> {
  const started = Date.now()
  const limit = limiter(options.concurrency ?? 1)
  const open: string[] = []
  const keys = await Promise.all(OBJECTS_STEP_CIRCUITS.map((c) => port.vk(c)))
  const hashes = keys.map((k) => BigInt(k.hash))
  const keysCommit = poseidon2Hash(hashes)
  const keyOf = (circuit: (typeof OBJECTS_STEP_CIRCUITS)[number]) =>
    keys[OBJECTS_STEP_CIRCUITS.indexOf(circuit)]!

  const run = (circuit: CircuitId, inputs: Record<string, unknown>): Promise<ProvedCircuit> =>
    limit(async () => {
      const proof = await port.prove(circuit, inputs)
      if (!(await port.verify(circuit, proof))) open.push(`${circuit} does not verify`)
      options.onProof?.({ circuit, executeMs: proof.executeMs, proveMs: proof.proveMs })
      return proof
    })

  let level: Promise<Proved>[] = plan.leaves.map((leaf, i) =>
    run(leaf.circuit, { ...leaf.inputs, keys_commit: toField(keysCommit) }).then((proof) => {
      const step = proof.publicInputs.map((f) => BigInt(f))
      if (step[0] !== leaf.stateIn || step[1] !== leaf.stateOut) {
        open.push(`objects leaf ${i} (${leaf.circuit}) leaves a state the plan does not`)
      }
      return { step, proofFields: proof.proofFields, vk: keyOf(leaf.circuit) }
    }),
  )
  // Awaited through the fold below, which is where a rejection is reported.
  for (const pending of level) pending.catch(() => undefined)

  let nodeCount = 0
  while (level.length > 2) {
    const next: Promise<Proved>[] = []
    for (let i = 0; i + 1 < level.length; i += 2) {
      const pair = Promise.all([level[i]!, level[i + 1]!])
      next.push(
        pair.then(async ([left, right]) => {
          if (left.step[1] !== right.step[0]) open.push("objects steps do not chain")
          const proof = await run("objectsNode", {
            left: stepInputs(left.step),
            left_proof: left.proofFields,
            left_vk: left.vk.fields,
            right: stepInputs(right.step),
            right_proof: right.proofFields,
            right_vk: right.vk.fields,
            keys: hashes.map(toField),
          })
          nodeCount++
          return {
            step: proof.publicInputs.map((f) => BigInt(f)),
            proofFields: proof.proofFields,
            vk: keyOf("objectsNode"),
          }
        }),
      )
    }
    if (level.length % 2 === 1) next.push(level[level.length - 1]!)
    level = next
  }

  const [left, right] = await Promise.all(level)
  if (!left || !right) throw new Error("an objects walk is at least two leaves")
  const root = await run("objects", {
    left: stepInputs(left.step),
    left_proof: left.proofFields,
    left_vk: left.vk.fields,
    right: stepInputs(right.step),
    right_proof: right.proofFields,
    right_vk: right.vk.fields,
    last: stateInputs(plan.last),
  })
  const [fonts, pages, file, len] = root.publicInputs.map((f) => BigInt(f))
  if (fonts !== plan.fontsCommit) open.push("the objects root publishes another fonts_commit")
  if (pages !== plan.pagesCommit) open.push("the objects root publishes another pages_commit")
  if (file !== plan.fileCommit) open.push("the objects root publishes another file_commit")
  if (Number(len) !== plan.last.fileLen) open.push("the objects root publishes another file length")
  return {
    publicInputs: root.publicInputs,
    proofFields: root.proofFields,
    fontsCommit: toField(plan.fontsCommit),
    pagesCommit: toField(plan.pagesCommit),
    fileCommit: toField(plan.fileCommit),
    fileLen: plan.last.fileLen,
    leafCount: plan.leaves.length,
    nodeCount,
    open,
    ms: Date.now() - started,
  }
}
