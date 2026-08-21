// Instant, client-side eligibility checks over a downloaded eligible-address tree
// (GET /api/eligibility/tree, the same JSON the server derives its trusted root from). Membership
// and Merkle-path extraction happen locally, so nothing about the address is ever sent to the
// server. Hashing is Poseidon2 (imt.ts), identical to the Noir circuit, so paths built here
// verify in-circuit.

import { toHex, type Hex } from "viem"
import type { EligibleAddressCategoryId } from "./constants"
import { MerkleTree, computeRoot } from "./imt"
import type { EligibleAddressTreeJson } from "./tree"

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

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
  private readonly byAddress = new Map<
    string,
    { category: EligibleAddressCategoryId; index: number }[]
  >()

  /**
   * `precomputedLayers` (from tree-worker.ts) skips the O(leaves) Poseidon2 build, which takes
   * seconds at production tree sizes and would jank the thread constructing this.
   */
  constructor(treeJson: EligibleAddressTreeJson, precomputedLayers?: bigint[][]) {
    this.tree = precomputedLayers
      ? MerkleTree.fromLayers(precomputedLayers)
      : new MerkleTree(treeJson.leaves.map((l) => BigInt(l.leaf)))
    // Sanity: the downloaded leaves must reproduce the published root.
    if (this.tree.root !== BigInt(treeJson.root)) {
      throw new Error("eligibility tree root does not match its leaves")
    }
    if (this.tree.leaves.length !== treeJson.leaves.length) {
      throw new Error("eligibility tree layers do not match the leaf list")
    }
    this.root = toHex(this.tree.root, { size: 32 })
    for (const leaf of treeJson.leaves) {
      const key = leaf.address.toLowerCase()
      const list = this.byAddress.get(key) ?? []
      list.push({ category: leaf.category, index: leaf.index })
      this.byAddress.set(key, list)
    }
  }

  /** Every category the address is eligible for (instant, local). */
  categoriesFor(address: string): EligibleAddressCategoryId[] {
    if (!ADDRESS_RE.test(address)) return []
    return (this.byAddress.get(address.toLowerCase()) ?? []).map((e) => e.category)
  }

  /** Poseidon2 inclusion proof for the (category, address) leaf, or null if not eligible. */
  merklePath(address: string, category: EligibleAddressCategoryId): MerklePathResult | null {
    if (!ADDRESS_RE.test(address)) return null
    const entry = (this.byAddress.get(address.toLowerCase()) ?? []).find(
      (e) => e.category === category,
    )
    if (!entry) return null
    const proof = this.tree.proof(entry.index)
    const leaf = this.tree.leaves[entry.index]
    // The extracted path must re-derive the published root.
    if (computeRoot(leaf, proof) !== this.tree.root) {
      throw new Error(`merkle path mismatch at leaf ${entry.index}`)
    }
    return {
      siblings: proof.siblings.map((s) => toHex(s, { size: 32 })),
      pathIndices: proof.pathIndices,
      root: this.root,
      leaf: toHex(leaf, { size: 32 }),
    }
  }
}
