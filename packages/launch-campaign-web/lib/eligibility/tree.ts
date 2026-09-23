// Builds the eligible-address Merkle tree from per-category address lists. It splits in two: the
// metadata, which is committed and is the root the server accepts proofs against, and the packed
// sorted leaf hashes (wire.ts), which are generated into the static build output for the client to
// download and check membership against locally. Only hashes travel: they test a candidate address
// someone already holds, but the eligible list cannot be read off them.

import { TREE_DEPTH, type EligibleAddressCategoryId } from "./constants"
import { MerkleTree, addressToField, leafHash } from "./imt"
import { packFields } from "./wire"

/** The committed trust anchor (lib/eligibility/data/eligible-addresses-tree.json). */
export interface EligibleAddressTreeMeta {
  hash: "poseidon2"
  depth: number
  root: string
  leafCount: number
}

export interface EligibleAddressTree extends EligibleAddressTreeMeta {
  /** Sorted leaf hashes, packed 32 bytes each: the served artifact's bytes. */
  leaves: Uint8Array
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

/**
 * Parse a one-address-per-line list. Blank lines and `#` comment lines are skipped; addresses are
 * lowercased and deduped. Throws on anything that is not a 20-byte 0x hex address.
 */
export function parseAddressList(text: string, source: string): string[] {
  const seen = new Set<string>()
  const lines = text.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (line === "" || line.startsWith("#")) continue
    if (!ADDRESS_RE.test(line)) {
      throw new Error(`${source}:${i + 1}: invalid address: ${line}`)
    }
    seen.add(line.toLowerCase())
  }
  return [...seen]
}

/**
 * Build the tree over every (category, address) pair, leaves sorted ascending by value. Sorting is
 * what lets the client find a leaf by binary search with no index at all; the same address may
 * appear under both categories (distinct leaves). Capacity is 2^TREE_DEPTH leaves.
 */
export function buildEligibleAddressTree(
  lists: { category: EligibleAddressCategoryId; addresses: string[] }[],
): EligibleAddressTree {
  const leaves: bigint[] = []
  for (const { category, addresses } of lists) {
    for (const address of addresses) {
      leaves.push(leafHash(category, addressToField(address)))
    }
  }
  leaves.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const tree = new MerkleTree(leaves)
  return {
    hash: "poseidon2",
    depth: TREE_DEPTH,
    root: tree.root.toString(),
    leafCount: leaves.length,
    leaves: packFields(leaves),
  }
}
