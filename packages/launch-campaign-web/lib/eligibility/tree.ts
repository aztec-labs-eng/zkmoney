// Builds the eligible-address Merkle tree from per-category address lists and serialises it as the
// file both sides trust: the root the server accepts proofs against, plus the sorted leaf hashes
// (wire.ts) the client downloads to answer membership and extract Merkle paths locally. Only the
// hashes are kept: they test a candidate address someone already holds, but the eligible list
// cannot be read off them.

import { TREE_DEPTH, type EligibleAddressCategoryId } from "./constants"
import { MerkleTree, addressToField, leafHash } from "./imt"
import { packFields } from "./wire"

export interface EligibleAddressTreeJson {
  hash: "poseidon2"
  depth: number
  root: string
  leafCount: number
  /** Sorted leaf hashes, packed 32 bytes each, base64. GET /api/eligibility/tree serves the bytes. */
  leavesBase64: string
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

/** The file's leaf hashes as the client receives them: the raw packed bytes. */
export function treeLeafBytes(tree: EligibleAddressTreeJson): Uint8Array {
  return new Uint8Array(Buffer.from(tree.leavesBase64, "base64"))
}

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
): EligibleAddressTreeJson {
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
    leavesBase64: Buffer.from(packFields(leaves)).toString("base64"),
  }
}
