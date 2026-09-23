// Instant, client-side eligibility checks over the downloaded tree (the sorted leaf hashes served at
// wire.ts `treeArtifactPath`, named by the root the server accepts proofs against). The address is
// hashed here and looked up by binary search over those hashes, so nothing about it is ever sent to
// the server and the download itself names nobody. Hashing is Poseidon2 (imt.ts), identical to the
// Noir circuit, so paths built here verify in-circuit.

import { toHex, type Hex } from "viem"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, type EligibleAddressCategoryId } from "./constants"
import { MerkleTree, addressToField, computeRoot, leafHash } from "./imt"
import { findSortedIndex, unpackFields } from "./wire"

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

const CATEGORIES = Object.values(ELIGIBLE_ADDRESS_CATEGORY_ID)

/** The tree as served: the published root plus its packed sorted leaf hashes. */
export interface EligibilityTreePayload {
  /** Field element, decimal or 0x hex. */
  root: string
  /** Sorted leaf hashes, 32 big-endian bytes each (wire.ts). */
  leaves: Uint8Array
}

export interface MerklePathResult {
  /** Sibling at each level, leaf -> root (32-byte hex). */
  siblings: Hex[]
  /** 1 if the node at that level is the right child, else 0. */
  pathIndices: number[]
  root: Hex
  leaf: Hex
}

export class EligibilityChecker {
  /** The tree root, as a 32-byte hex field element. */
  readonly root: Hex
  private readonly tree: MerkleTree

  /**
   * `precomputedLayers` (from tree-worker.ts, or the IndexedDB cache it feeds) skips the
   * O(leaves) Poseidon2 build, which takes a minute at production tree sizes.
   */
  constructor(payload: EligibilityTreePayload, precomputedLayers?: bigint[][]) {
    const leaves = unpackFields(payload.leaves)
    this.tree = precomputedLayers
      ? MerkleTree.fromLayers(precomputedLayers)
      : new MerkleTree(leaves)
    // Matching the published root pins the exact leaf sequence, ascending order included, so the
    // binary search below needs no separate proof that the download was not reordered.
    if (this.tree.root !== BigInt(payload.root)) {
      throw new Error("eligibility tree root does not match its leaves")
    }
    if (this.tree.leaves.length !== leaves.length) {
      throw new Error("eligibility tree layers do not match the leaf list")
    }
    this.root = toHex(this.tree.root, { size: 32 })
  }

  /** Every category the address is eligible for: one leaf hash and one binary search each. */
  categoriesFor(address: string): EligibleAddressCategoryId[] {
    if (!ADDRESS_RE.test(address)) return []
    const addressField = addressToField(address)
    return CATEGORIES.filter((category) => this.leafIndex(category, addressField) >= 0)
  }

  /** Poseidon2 inclusion proof for the (category, address) leaf, or null if not eligible. */
  merklePath(address: string, category: EligibleAddressCategoryId): MerklePathResult | null {
    if (!ADDRESS_RE.test(address)) return null
    const index = this.leafIndex(category, addressToField(address))
    if (index < 0) return null
    const proof = this.tree.proof(index)
    const leaf = this.tree.leaves[index]
    // The extracted path must re-derive the published root.
    if (computeRoot(leaf, proof) !== this.tree.root) {
      throw new Error(`merkle path mismatch at leaf ${index}`)
    }
    return {
      siblings: proof.siblings.map((s) => toHex(s, { size: 32 })),
      pathIndices: proof.pathIndices,
      root: this.root,
      leaf: toHex(leaf, { size: 32 }),
    }
  }

  private leafIndex(category: EligibleAddressCategoryId, addressField: bigint): number {
    return findSortedIndex(this.tree.leaves, leafHash(category, addressField))
  }
}
