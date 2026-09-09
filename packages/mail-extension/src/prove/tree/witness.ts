/** Witnesses for the three tree circuits, in the shape `abiEncode` takes. */

import { type RangeClaim, toInputMap } from "./claim"
import { CAND_CHAIN_SEED, INFLATE_BIT_START, MAX_CANDIDATES, REF_STATE_FIELDS } from "./constants"
import { toField, ZERO_FIELD } from "./field"
import type { InputMap } from "./port"
import type { ChunkPlan } from "./plan"

/** The three key hashes every claim carries up the tree, and the root pins at the top. */
export interface KeySet {
  leaf: string
  finalLeaf: string
  node: string
}

/** What the leftmost leaf starts from. The root asserts each of these is where the chain began. */
export const CHAIN_START = {
  candChain: toField(CAND_CHAIN_SEED),
  refState: new Array<string>(REF_STATE_FIELDS).fill(ZERO_FIELD),
  inflateBit: INFLATE_BIT_START,
}

export interface LeafInputs {
  chunk: ChunkPlan
  window: Uint8Array
  shaStateIn: number[]
  candChainIn: string
  refStateIn: string[]
  inflateBitIn: number
  keys: KeySet
}

export function leafInputMap(input: LeafInputs): InputMap {
  return {
    witness: {
      window: Array.from(input.window),
      first_index: input.chunk.index,
      start_offset: input.chunk.start,
      byte_len: input.chunk.len,
      sha_state_in: input.shaStateIn,
      cand_chain_in: input.candChainIn,
      ref_state_in: input.refStateIn,
      inflate_bit_in: input.inflateBitIn,
      leaf_vk_hash: input.keys.leaf,
      final_leaf_vk_hash: input.keys.finalLeaf,
      node_vk_hash: input.keys.node,
    },
  }
}

export interface ChildProof {
  claim: RangeClaim
  proofFields: string[]
  vkey: string[]
  vkeyHash: string
}

export function nodeInputMap(left: ChildProof, right: ChildProof): InputMap {
  return {
    left: toInputMap(left.claim),
    left_proof: childProofMap(left),
    right: toInputMap(right.claim),
    right_proof: childProofMap(right),
  }
}

const childProofMap = (child: ChildProof) => ({
  vkey: child.vkey,
  proof: child.proofFields,
  vkey_hash: child.vkeyHash,
})

/**
 * Everything the root adds beyond the tree.
 *
 * Both are other lanes' work. `dkimWitness` is what `invoice_dkim::verify_dkim` runs RSA-2048
 * over: the signed header preimage and the pointers into it, which nothing here reconstructs yet.
 * `candidates` is the list the leaves' chain opens to. The shape is here so the orchestrator is
 * complete when they land, not so it can run today.
 *
 * There is no payout destination here. The leaves read it out of the signed bytes and `fold`
 * merged their readings, so the root reduces `tree.dest` rather than taking a number from the
 * prover — which is the whole reason `invoice_destination` exists.
 */
export interface RootExtras {
  /** Seconds. The verifier's clock, which the DKIM key validity window is checked against. */
  now: number
  dkimWitness: unknown
  candidates: unknown[]
}

export function rootInputMap(tree: ChildProof, extras: RootExtras): InputMap {
  // A fixed-length array in the ABI. The root replays only `tree.cand_count` of it and the rest
  // must be the sealed sentinel, so a short list is an encoding error rather than a smaller set.
  if (extras.candidates.length !== MAX_CANDIDATES) {
    throw new Error(`root takes ${MAX_CANDIDATES} candidate slots, got ${extras.candidates.length}`)
  }
  return {
    now: extras.now,
    tree: toInputMap(tree.claim),
    tree_proof: childProofMap(tree),
    dkim_witness: extras.dkimWitness,
    candidates: extras.candidates,
  }
}
