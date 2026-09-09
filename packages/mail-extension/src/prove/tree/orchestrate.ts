/**
 * Drive the tree: split the body, prove every leaf, fold pairwise to one claim.
 *
 * The whole reason this exists is memory. The monolithic invoice circuit is 8,976,643 gates and
 * ~1.8M is the wasm32 ceiling, so it can never prove in a browser however fast the machine is. The
 * tree's circuits all sit under it — measured with `bb gates` on 2026-09-09, an interior leaf is
 * 738,000, a final leaf 1,220,357 and an aggregation node 1,429,541 — so a body of any length
 * proves in the memory the largest of them costs, a bound that does not move with the body.
 * Measured in Chromium at 16 threads: two chunks peaked at 4,679 MiB and five at 4,685 MiB.
 *
 * Nothing here trusts anything. Each claim comes back out of its own proof's public inputs, and
 * `foldFailure` re-checks the seam under `fold`'s own rules before a node witness is built: the
 * circuit is still the authority, this only turns a doomed fold from a minute of proving into a
 * thrown error.
 *
 * Proofs run one at a time. bb.js spends every thread on one proof, so a second in flight would
 * halve the threads and double the peak — and peak is the thing this design is buying.
 */

import { assertRoundTrip, foldFailure, type RangeClaim } from "./claim"
import { CHUNK_BYTES } from "./constants"
import { compressBlocks, digest, packDigest, SHA256_IV } from "./sha256"
import { toField } from "./field"
import { type ChunkPlan, planTree, type TreePlan } from "./plan"
import type { CircuitId, ProvedCircuit, ProvingPort } from "./port"
import {
  CHAIN_START,
  type ChildProof,
  type KeySet,
  leafInputMap,
  nodeInputMap,
  type RootExtras,
  rootInputMap,
} from "./witness"
import { chunkBytes, leafWindow } from "./window"

export interface TreeProgress {
  /** Tasks finished, out of `plan.tasks.length`. */
  done: number
  total: number
  stage: "leaf" | "node"
  /** Chunk index for a leaf; the chunk range for a node. */
  label: string
  ms: number
}

export interface TreeStep {
  circuit: string
  label: string
  /** What this step published. A leaf's `candCount` is how many figures its own chunk owns. */
  claim: RangeClaim
  executeMs: number
  proveMs: number
  verifyMs: number
}

export interface TreeReport {
  plan: TreePlan
  /** The single claim covering the whole body — a node's, or a lone leaf's for a short body. */
  top: ChildProof
  /** SHA-256 of the body, computed here, against which `top.claim.body_digest` is checked. */
  bodyDigest: Uint8Array
  timings: TreeStep[]
  totalMs: number
}

export interface TreeOptions {
  onProgress?: (progress: TreeProgress) => void
}

export async function proveTree(
  body: Uint8Array,
  port: ProvingPort,
  options: TreeOptions = {},
): Promise<TreeReport> {
  const started = Date.now()
  const plan = planTree(body.length)
  const keys = await keySet(port)
  const timings: TreeReport["timings"] = []

  // Filled as tasks finish; a fold only ever reads positions behind it, which `assertPlanShape`
  // has already checked.
  const proved = new Array<ChildProof | undefined>(plan.tasks.length)

  // Chunk i's `sha_state_in` is chunk i-1's `sha_state_out`. The leaf circuit recomputes it from
  // its own bytes and `fold` forces the seam to agree, so a wrong state here fails rather than
  // passes quietly.
  let shaState = Array.from(SHA256_IV)
  const shaStates: number[][] = []
  for (const chunk of plan.chunks) {
    shaStates.push(shaState)
    if (!chunk.final) shaState = compressBlocks(shaState, chunkBytes(body, chunk))
  }

  // The candidate list, the reference scanner and the inflate cursor chain the same way, but their
  // `_out` values are only known once a leaf has been proved. That is fine because the plan proves the leaves first
  // and in chunk order — `assertPlanShape` requires it — so chunk i's inputs are chunk i-1's
  // outputs, read off the claim it just published.
  let candChain = CHAIN_START.candChain
  let refState = CHAIN_START.refState
  let inflateBit = CHAIN_START.inflateBit

  let done = 0
  for (let i = 0; i < plan.tasks.length; i++) {
    const task = plan.tasks[i]
    if (task.kind === "leaf") {
      const chunk = task.chunk
      const circuit = chunk.final ? "leafFinal" : "leaf"
      const inputs = leafInputMap({
        chunk,
        window: leafWindow(body, chunk),
        shaStateIn: shaStates[chunk.index],
        candChainIn: candChain,
        refStateIn: refState,
        inflateBitIn: inflateBit,
        keys,
      })
      const result = await port.prove(circuit, inputs)
      const claim = assertRoundTrip(result.publicInputs)
      assertLeafClaim(claim, chunk)
      candChain = claim.candChainOut
      refState = claim.refStateOut
      inflateBit = claim.inflateBitOut
      const verifyMs = await verified(port, circuit, result)
      proved[i] = { claim, proofFields: result.proofFields, ...(await keyOf(port, circuit)) }
      timings.push({
        circuit,
        label: `chunk ${chunk.index}`,
        claim,
        executeMs: result.executeMs,
        proveMs: result.proveMs,
        verifyMs,
      })
      options.onProgress?.({
        done: ++done,
        total: plan.tasks.length,
        stage: "leaf",
        label: `chunk ${chunk.index}`,
        ms: result.executeMs + result.proveMs,
      })
      continue
    }

    const left = required(proved[task.left], task.left)
    const right = required(proved[task.right], task.right)
    const failure = foldFailure(left.claim, right.claim)
    if (failure !== null) {
      throw new FoldRejected(failure, left.claim, right.claim)
    }
    const result = await port.prove("node", nodeInputMap(left, right))
    const claim = assertRoundTrip(result.publicInputs)
    const label = `chunks ${claim.firstIndex}..${claim.firstIndex + claim.chunkCount - 1}`
    const verifyMs = await verified(port, "node", result)
    proved[i] = { claim, proofFields: result.proofFields, ...(await keyOf(port, "node")) }
    timings.push({
      circuit: "node",
      label,
      claim,
      executeMs: result.executeMs,
      proveMs: result.proveMs,
      verifyMs,
    })
    options.onProgress?.({
      done: ++done,
      total: plan.tasks.length,
      stage: "node",
      label,
      ms: result.executeMs + result.proveMs,
    })
  }

  const top = required(proved[plan.top], plan.top)
  const bodyDigest = digest(body)
  assertTopClaim(top.claim, plan, bodyDigest)

  return { plan, top, bodyDigest, timings, totalMs: Date.now() - started }
}

/**
 * Check a proof, and say what that cost.
 *
 * A recursive UltraHonk verification decides nothing at proving time — it reduces the child to a
 * pairing check and defers it into the parent's accumulator — so a node proves over a child that
 * does not verify. Measured against the compiled circuits: an interior leaf's proof handed to the
 * node against the FINAL leaf's key produced a proof in 8.8 s, and that proof verified false. So
 * every proof this loop makes is checked where it is made, which is also what localises the failure
 * to one chunk instead of to the root of a 44-proof tree.
 */
async function verified(
  port: ProvingPort,
  circuit: CircuitId,
  result: ProvedCircuit,
): Promise<number> {
  const started = Date.now()
  const ok = await port.verify(circuit, result)
  if (!ok) throw new ProofRejected(circuit)
  return Date.now() - started
}

/** A proof the proving system made and then would not accept. */
export class ProofRejected extends Error {
  constructor(readonly circuit: string) {
    super(`the ${circuit} proof does not verify`)
    this.name = "ProofRejected"
  }
}

/** A fold the tree cannot make. Carries both claims, because which field disagrees is the finding. */
export class FoldRejected extends Error {
  constructor(readonly assertion: string, readonly left: RangeClaim, readonly right: RangeClaim) {
    super(`fold would fail: ${assertion}`)
    this.name = "FoldRejected"
  }
}

/**
 * The key hashes every leaf carries and every parent admits.
 *
 * A node cannot compile in its own — the hash would be of the circuit containing it — so the
 * admissible set rides up as public input and the root, alone outside the set, pins it. Which means
 * this must be right: a leaf carrying a wrong hash makes a claim its own parent refuses.
 */
async function keySet(port: ProvingPort): Promise<KeySet> {
  const [leaf, finalLeaf, node] = await Promise.all([
    port.vk("leaf"),
    port.vk("leafFinal"),
    port.vk("node"),
  ])
  return { leaf: leaf.hash, finalLeaf: finalLeaf.hash, node: node.hash }
}

async function keyOf(port: ProvingPort, circuit: "leaf" | "leafFinal" | "node") {
  const key = await port.vk(circuit)
  return { vkey: key.fields, vkeyHash: key.hash }
}

function required(child: ChildProof | undefined, index: number): ChildProof {
  if (!child) throw new Error(`task ${index} has no proof`)
  return child
}

/** What the plan said this leaf would claim. A mismatch means the witness did not go where it was sent. */
function assertLeafClaim(claim: RangeClaim, chunk: ChunkPlan): void {
  if (claim.firstIndex !== chunk.index) throw new Error("leaf claims the wrong chunk index")
  if (claim.chunkCount !== 1) throw new Error("leaf claims more than one chunk")
  if (claim.startOffset !== chunk.start) throw new Error("leaf claims the wrong start offset")
  if (claim.byteLen !== chunk.len) throw new Error("leaf claims the wrong length")
  if (claim.isFinal !== chunk.final) throw new Error("leaf disagrees with the plan about finality")
  if (!chunk.final && chunk.len !== CHUNK_BYTES) throw new Error("interior chunk is not full")
}

/**
 * `assert_root_shape`, minus the parts only the root can do.
 *
 * The root checks these against compiled-in constants; running them here means a tree that could
 * never satisfy the root is reported by name instead of by a failed proof at the end of the run.
 */
function assertTopClaim(claim: RangeClaim, plan: TreePlan, bodyDigest: Uint8Array): void {
  if (claim.firstIndex !== 0) throw new Error("tree does not start at chunk zero")
  if (claim.startOffset !== 0) throw new Error("tree does not start at byte zero")
  if (claim.chunkCount !== plan.chunks.length) throw new Error("tree drops a chunk")
  if (claim.byteLen !== plan.bodyLen) throw new Error("tree does not cover the body")
  if (!claim.isFinal) throw new Error("tree does not reach the end of the body")
  const [hi, lo] = packDigest(bodyDigest)
  if (BigInt(claim.bodyDigest[0]) !== hi || BigInt(claim.bodyDigest[1]) !== lo) {
    throw new Error("the tree hashed something other than the body")
  }
  const stateIn = claim.shaStateIn.map((w) => toField(w)).join(",")
  if (stateIn !== SHA256_IV.map((w) => toField(w)).join(",")) {
    throw new Error("tree does not start at the SHA-256 IV")
  }
}

/**
 * The last proof: one recursive verification of the tree's single top claim, plus everything the
 * tree could not do — the RSA signature over the header, the body hash against `bh=`, and the
 * scoring pass whose four global features are properties of the whole candidate set.
 *
 * It verifies ONE proof, not two, because a node's claim and a leaf's claim are the same 50 fields:
 * `tree` is a node's for a multi-chunk body and a leaf's for a body under 4 KiB, and this does not
 * branch on which.
 *
 * THIS DOES NOT PROVE TODAY, and the reasons are three other lanes':
 *   - `root/src/main.nr` compiles in `LEAF_VK_HASH = FINAL_LEAF_VK_HASH = NODE_VK_HASH = 0`, and
 *     `assert_root_shape` pins the tree's carried set against them. A tree carrying the real hashes
 *     — which is the only kind a node will accept — fails there. Filling them changes the root's
 *     own vk, which the on-chain tier registry pins at ROLE_INVOICE, so the ordering is a
 *     deployment constraint rather than a chore.
 *   - `assert_root_shape` requires `cand_count != 0`, and the sweep in `libs/leaf/src/sweep.nr` is
 *     a stub that reports none.
 *   - `verify_dkim` is stubbed in `root/src/dkim_seam.nr`, because `zkEmail::dkim` lives in a bin
 *     crate and nargo will not let one be depended on.
 * The call is here so the orchestrator is complete when they land; it fails by the circuit's own
 * assertion until then, which is the honest failure.
 */
export async function proveRoot(
  tree: ChildProof,
  extras: RootExtras,
  port: ProvingPort,
): Promise<ProvedCircuit> {
  const result = await port.prove("root", rootInputMap(tree, extras))
  if (!(await port.verify("root", result))) throw new ProofRejected("root")
  return result
}
