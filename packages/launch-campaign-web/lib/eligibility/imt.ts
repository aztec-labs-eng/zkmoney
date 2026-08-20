// Single fixed-depth Merkle tree over all (category, address) eligibility leaves, hashed with
// Poseidon2 to match the Noir circuit. Leaf = H(category, address) where `category` is the numeric
// category id and `address` is the 20-byte ETH address as a field element.
//
// Poseidon2 here (@zkpassport/poseidon2) produces identical field values to the circuit's
// `poseidon::poseidon2::Poseidon2::hash([a, b], 2)`, so a root/path built here verifies in-circuit.
// Empty positions use ZERO_LEAF, with each level's empty-subtree hash derived by hashing the level
// below with itself, the same convention the circuit's `compute_merkle_root` folds against.

import { poseidon2Hash } from "@zkpassport/poseidon2"
import { TREE_DEPTH, ZERO_LEAF } from "./constants"

/** Poseidon2 2-to-1 compression. */
export function hashPair(left: bigint, right: bigint): bigint {
  return poseidon2Hash([left, right])
}

/** Leaf = Poseidon2(category, address). */
export function leafHash(category: number, addressField: bigint): bigint {
  return poseidon2Hash([BigInt(category), addressField])
}

/** The 20-byte address as a field element (the circuit's `address` input). */
export function addressToField(address: string): bigint {
  return BigInt(address.toLowerCase())
}

/** Empty-subtree hash at each level: zeros[0] = ZERO_LEAF, zeros[l] = H(z,z). */
export function zeroHashes(depth: number = TREE_DEPTH): bigint[] {
  const zeros: bigint[] = [ZERO_LEAF]
  for (let level = 0; level < depth; level++) {
    zeros.push(hashPair(zeros[level], zeros[level]))
  }
  return zeros
}

export interface MerkleProof {
  siblings: bigint[]
  /** 1 if the node at that level is the right child, else 0. */
  pathIndices: number[]
}

/**
 * Merkle tree with leaves packed contiguously from index 0; missing right siblings at any level
 * use that level's empty-subtree hash.
 */
export class MerkleTree {
  readonly depth: number
  readonly leaves: bigint[]
  /** layers[0] = leaves, layers[depth] = [root]. */
  readonly layers: bigint[][]
  private readonly zeros: bigint[]

  constructor(leaves: bigint[], depth: number = TREE_DEPTH, precomputedLayers?: bigint[][]) {
    if (leaves.length > 2 ** depth) {
      throw new Error(`too many leaves (${leaves.length}) for depth ${depth}`)
    }
    this.depth = depth
    this.leaves = leaves
    this.zeros = zeroHashes(depth)
    this.layers = precomputedLayers ?? this.build()
  }

  /**
   * Reuse layers hashed elsewhere (a Web Worker) instead of re-hashing on this thread. The layers
   * are trusted as-is apart from shape checks; `proof()` re-derivation still guards path use.
   */
  static fromLayers(layers: bigint[][], depth: number = TREE_DEPTH): MerkleTree {
    if (layers.length !== depth + 1) {
      throw new Error(`expected ${depth + 1} layers, got ${layers.length}`)
    }
    return new MerkleTree(layers[0], depth, layers)
  }

  private build(): bigint[][] {
    const layers: bigint[][] = [this.leaves.slice()]
    for (let level = 0; level < this.depth; level++) {
      const current = layers[level]
      const next: bigint[] = []
      for (let i = 0; i < current.length; i += 2) {
        const left = current[i]
        const right = i + 1 < current.length ? current[i + 1] : this.zeros[level]
        next.push(hashPair(left, right))
      }
      layers.push(next)
    }
    return layers
  }

  get root(): bigint {
    return this.layers[this.depth][0] ?? this.zeros[this.depth]
  }

  /** Inclusion proof for the leaf at `index`. */
  proof(index: number): MerkleProof {
    if (index < 0 || index >= this.leaves.length) {
      throw new Error(`leaf index ${index} out of range (${this.leaves.length})`)
    }
    const siblings: bigint[] = []
    const pathIndices: number[] = []
    let idx = index
    for (let level = 0; level < this.depth; level++) {
      const current = this.layers[level]
      const isRight = idx & 1
      const siblingIdx = isRight ? idx - 1 : idx + 1
      const sibling = siblingIdx < current.length ? current[siblingIdx] : this.zeros[level]
      siblings.push(sibling)
      pathIndices.push(isRight)
      idx >>= 1
    }
    return { siblings, pathIndices }
  }
}

/** Re-derive the root from a leaf + proof (mirrors the circuit's fold). */
export function computeRoot(leaf: bigint, proof: MerkleProof): bigint {
  let current = leaf
  for (let level = 0; level < proof.siblings.length; level++) {
    const sibling = proof.siblings[level]
    current =
      proof.pathIndices[level] === 1 ? hashPair(sibling, current) : hashPair(current, sibling)
  }
  return current
}
