/**
 * Split the body, prove every leaf, and hand the escrow the set.
 *
 * The reason the body is split at all is memory. The monolithic invoice circuit is 11,131,635 gates
 * and ~1.8M is the wasm32 ceiling, so it can never prove in a browser however fast the machine is.
 * Every leaf sits under it — measured with `bb gates`, an interior leaf is 1,465,522 and a final
 * leaf 1,579,557 — so a body of any length proves in the memory the larger of them costs, a bound
 * that barely moves with the body: measured in Chromium at 16 threads, a two-chunk body peaks at
 * 7,450 MiB and a five-chunk one at 8,383 MiB, so 3.9x the bytes costs 7% more memory and 2.4x the
 * wall time. Bounded by the largest single circuit rather than constant.
 *
 * Nothing above the leaves. `PaylinkEmail::deposit_with_invoice` verifies all of them itself and
 * does the joins in its own circuit, so `n` chunks cost `n` proofs.
 *
 * Nothing here trusts anything. Each claim comes back out of its own proof's public inputs, and
 * `foldFailure` re-checks each seam under `fold`'s own rules: the escrow is still the authority,
 * this only turns a doomed deposit from a minute of proving into a thrown error that names the
 * chunk.
 *
 * In the browser proofs run one at a time: bb.js spends every thread on one proof, so a second in
 * flight would halve the threads and double the peak — and peak is the thing this design is buying.
 * A port that spreads proofs over a pool takes `concurrency` above one, and then each leaf is
 * solved off the previous leaf's solved return value while that proof is still running. The seam
 * checks are the same either way, in chunk order, over the proofs' own public inputs.
 */

import { assertRoundTrip, foldFailure, type RangeClaim } from "./claim"
import { CHUNK_BYTES, HALO_BACK, KIND_BASE64, KIND_FINAL, KIND_INTERIOR } from "./constants"
import { compressBlocks, digest, packDigest, SHA256_IV } from "./sha256"
import { toField } from "./field"
import { type ChunkKind, type ChunkPlan, type LeafPlan, planLeaves } from "./plan"
import type { CircuitId, ProvedCircuit, ProvingPort, VerificationKey } from "./port"
import { findSender } from "./sender"
import { CHAIN_START, type LeafProof, leafInputMap } from "./witness"
import { chunkBytes, leafWindow } from "./window"

/** Which circuit proves a chunk of each kind, and which `KIND_*` its claim must then carry. */
const CIRCUIT_OF: Record<ChunkKind, CircuitId> = {
  sweep: "leaf",
  final: "leafFinal",
  base64: "leafB64",
}

const KIND_OF: Record<ChunkKind, number> = {
  sweep: KIND_INTERIOR,
  final: KIND_FINAL,
  base64: KIND_BASE64,
}

/** The keys the escrow verifies against, and holds to its proof-tier registry. One per kind. */
export interface LeafKeys {
  leaf: VerificationKey
  leafFinal: VerificationKey
  leafB64: VerificationKey
}

export interface LeafProgress {
  /** Leaves finished, out of `plan.chunks.length`. */
  done: number
  total: number
  stage: "leaf"
  /** Chunk index. */
  label: string
  ms: number
}

export interface LeafStep {
  circuit: CircuitId
  label: string
  /** What this leaf published. `candCount` is how many figures its own chunk owns. */
  claim: RangeClaim
  executeMs: number
  proveMs: number
  verifyMs: number
}

export interface LeafReport {
  plan: LeafPlan
  /** In offset order, which is the order the escrow joins them in. */
  leaves: LeafProof[]
  keys: LeafKeys
  /** SHA-256 of the body, computed here, against which the last leaf's `bodyDigest` is checked. */
  bodyDigest: Uint8Array
  timings: LeafStep[]
  totalMs: number
}

export interface LeafOptions {
  onProgress?: (progress: LeafProgress) => void
  /**
   * The decoded window each base64 chunk publishes, by chunk index, in the chunk's own decoded
   * frame (`locateDecoded`). A chunk with none commits to nothing, and the inflate proof of a
   * stream inside it has nothing to join to.
   */
  decoded?: ReadonlyMap<number, { offset: number; len: number }>
  /**
   * Proofs the port takes at once. Above one, the next leaf's witness is solved while this leaf
   * proves, and each proof is verified as soon as it exists rather than after its seam is checked.
   */
  concurrency?: number
  /**
   * The DKIM From domain. Each swept leaf that prints `@domain` points at it and publishes the
   * payee field over it; the escrow holds the body's to the signature. Absent, no leaf names one.
   */
  senderDomain?: string
}

interface ChainIn {
  candChain: string
  refState: string[]
  inflateBit: number
}

interface Launched {
  circuit: CircuitId
  proof: Promise<ProvedCircuit>
  /** Set when verification was started ahead of the seam check. */
  verified: Promise<{ ok: boolean; ms: number }> | null
}

export async function proveLeaves(
  body: Uint8Array,
  port: ProvingPort,
  options: LeafOptions = {},
): Promise<LeafReport> {
  const started = Date.now()
  const plan = planLeaves(body)
  const timings: LeafReport["timings"] = []

  // Chunk i's `sha_state_in` is chunk i-1's `sha_state_out`. The leaf circuit recomputes it from
  // its own bytes and `fold` forces the seam to agree, so a wrong state here fails rather than
  // passes quietly.
  let shaState = Array.from(SHA256_IV)
  const shaStates: number[][] = []
  for (const chunk of plan.chunks) {
    shaStates.push(shaState)
    if (chunk.kind !== "final") shaState = compressBlocks(shaState, chunkBytes(body, chunk))
  }

  // The candidate list, the reference scanner and the inflate cursor chain the same way, but their
  // `_out` values are only known once a leaf's witness has been solved. Chunk i's inputs are chunk
  // i-1's outputs: read off the proof it published, or ahead of that off its solved return value.
  const ahead = (options.concurrency ?? 1) > 1
  const launched: (Launched | undefined)[] = []
  const launch = (i: number, chainIn: ChainIn): void => {
    const chunk = plan.chunks[i]!
    const circuit = CIRCUIT_OF[chunk.kind]
    const decoded = options.decoded?.get(chunk.index)
    if (decoded && chunk.kind !== "base64") {
      throw new Error(`chunk ${chunk.index} is ${chunk.kind} and decodes nothing`)
    }
    const window = leafWindow(body, chunk)
    const sender =
      options.senderDomain && chunk.kind !== "base64"
        ? findSender(window, HALO_BACK + chunk.len, options.senderDomain)
        : null
    const inputs = leafInputMap({
      chunk,
      window,
      shaStateIn: shaStates[chunk.index],
      candChainIn: chainIn.candChain,
      refStateIn: chainIn.refState,
      inflateBitIn: chainIn.inflateBit,
      ...(decoded ? { decodedOffset: decoded.offset, decodedLen: decoded.len } : {}),
      ...(sender ? { sender } : {}),
    })
    const next = ahead && i + 1 < plan.chunks.length ? i + 1 : null
    const proof = port.prove(
      circuit,
      inputs,
      next === null
        ? undefined
        : {
            onSolved: (publicInputs) => {
              try {
                const solved = assertRoundTrip(publicInputs)
                launch(next, {
                  candChain: solved.candChainOut,
                  refState: solved.refStateOut,
                  inflateBit: solved.inflateBitOut,
                })
              } catch (error) {
                launched[next] = { circuit, proof: Promise.reject(error), verified: null }
                launched[next]!.proof.catch(() => undefined)
              }
            },
          },
    )
    const verified = ahead
      ? proof.then(async (result) => {
          const started = Date.now()
          const ok = await port.verify(circuit, result)
          return { ok, ms: Date.now() - started }
        })
      : null
    // Awaited in chunk order below, which is where a rejection is reported.
    proof.catch(() => undefined)
    verified?.catch(() => undefined)
    launched[i] = { circuit, proof, verified }
  }

  let chainIn: ChainIn = {
    candChain: CHAIN_START.candChain,
    refState: CHAIN_START.refState,
    inflateBit: CHAIN_START.inflateBit,
  }

  const leaves: LeafProof[] = []
  for (const [i, chunk] of plan.chunks.entries()) {
    if (!launched[i]) launch(i, chainIn)
    const { circuit, proof, verified } = launched[i]!
    const result = await proof
    const claim = assertRoundTrip(result.publicInputs)
    assertLeafClaim(claim, chunk)
    const previous = leaves[leaves.length - 1]
    if (previous) {
      const failure = foldFailure(previous.claim, claim)
      if (failure !== null) throw new SeamRejected(failure, previous.claim, claim)
    }
    chainIn = {
      candChain: claim.candChainOut,
      refState: claim.refStateOut,
      inflateBit: claim.inflateBitOut,
    }

    const verifyStart = Date.now()
    const check = verified ? await verified : { ok: await port.verify(circuit, result), ms: 0 }
    if (!check.ok) throw new ProofRejected(circuit)
    const verifyMs = verified ? check.ms : Date.now() - verifyStart

    leaves.push({ claim, proofFields: result.proofFields })
    timings.push({
      circuit,
      label: `chunk ${chunk.index}`,
      claim,
      executeMs: result.executeMs,
      proveMs: result.proveMs,
      verifyMs,
    })
    options.onProgress?.({
      done: leaves.length,
      total: plan.chunks.length,
      stage: "leaf",
      label: `chunk ${chunk.index}`,
      ms: result.executeMs + result.proveMs,
    })
  }

  const bodyDigest = digest(body)
  assertWholeBody(leaves, plan, bodyDigest)

  const [leaf, leafFinal, leafB64] = await Promise.all([
    port.vk("leaf"),
    port.vk("leafFinal"),
    port.vk("leafB64"),
  ])
  return {
    plan,
    leaves,
    keys: { leaf, leafFinal, leafB64 },
    bodyDigest,
    timings,
    totalMs: Date.now() - started,
  }
}

/** A proof the proving system made and then would not accept. */
export class ProofRejected extends Error {
  constructor(readonly circuit: string) {
    super(`the ${circuit} proof does not verify`)
    this.name = "ProofRejected"
  }
}

/** A seam the escrow cannot join. Carries both claims, because which field disagrees is the finding. */
export class SeamRejected extends Error {
  constructor(readonly assertion: string, readonly left: RangeClaim, readonly right: RangeClaim) {
    super(`the join would fail: ${assertion}`)
    this.name = "SeamRejected"
  }
}

/** What the plan said this leaf would claim. A mismatch means the witness did not go where it was sent. */
function assertLeafClaim(claim: RangeClaim, chunk: ChunkPlan): void {
  if (claim.firstIndex !== chunk.index) throw new Error("leaf claims the wrong chunk index")
  if (claim.chunkCount !== 1) throw new Error("leaf claims more than one chunk")
  if (claim.startOffset !== chunk.start) throw new Error("leaf claims the wrong start offset")
  if (claim.byteLen !== chunk.len) throw new Error("leaf claims the wrong length")
  if (claim.kind !== KIND_OF[chunk.kind])
    throw new Error("leaf disagrees with the plan about its kind")
  if (chunk.kind === "sweep" && (chunk.len % 64 !== 0 || chunk.len > CHUNK_BYTES)) {
    throw new Error("interior chunk is not a whole block run")
  }
}

/**
 * `assert_root_shape`, over the set rather than inside a circuit.
 *
 * The escrow checks these itself; running them here means a set it could never accept is reported
 * by name instead of by a reverted transaction after every proof in it has been made.
 */
function assertWholeBody(leaves: LeafProof[], plan: LeafPlan, bodyDigest: Uint8Array): void {
  const first = leaves[0]?.claim
  const last = leaves[leaves.length - 1]?.claim
  if (!first || !last) throw new Error("no leaf was proved")
  if (first.firstIndex !== 0) throw new Error("the leaves do not start at chunk zero")
  if (first.startOffset !== 0) throw new Error("the leaves do not start at byte zero")
  if (leaves.length !== plan.chunks.length) throw new Error("a chunk was dropped")
  if (last.startOffset + last.byteLen !== plan.bodyLen) {
    throw new Error("the leaves do not cover the body")
  }
  if (last.kind !== KIND_FINAL) throw new Error("the leaves do not reach the end of the body")
  const [hi, lo] = packDigest(bodyDigest)
  if (BigInt(last.bodyDigest[0]) !== hi || BigInt(last.bodyDigest[1]) !== lo) {
    throw new Error("the leaves hashed something other than the body")
  }
  const stateIn = first.shaStateIn.map((w) => toField(w)).join(",")
  if (stateIn !== SHA256_IV.map((w) => toField(w)).join(",")) {
    throw new Error("the leaves do not start at the SHA-256 IV")
  }
}

export type { ProvedCircuit }
