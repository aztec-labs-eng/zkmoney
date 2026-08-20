// Builds the serialisable eligible-address Merkle tree from per-category address lists. The JSON
// carries each leaf's field inputs (category + address as a field) so the prover can assemble the
// circuit witness, and the sorted leaves alone are enough to rebuild the tree and re-derive paths.

import { TREE_DEPTH, type EligibleAddressCategoryId } from "./constants"
import { MerkleTree, addressToField, leafHash } from "./imt"

export interface EligibleAddressLeaf {
  index: number
  category: EligibleAddressCategoryId
  /** Lowercase 0x hex. */
  address: string
  /** Address as a decimal field (the circuit's `address` input). */
  addressField: string
  /** Poseidon2(category, address) as a decimal field. */
  leaf: string
}

export interface EligibleAddressTreeJson {
  hash: "poseidon2"
  depth: number
  root: string
  leafCount: number
  leaves: EligibleAddressLeaf[]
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
 * Build the tree over every (category, address) pair, leaves sorted ascending by value. The same
 * address may appear under both categories (distinct leaves); capacity is 2^TREE_DEPTH leaves.
 */
export function buildEligibleAddressTree(
  lists: { category: EligibleAddressCategoryId; addresses: string[] }[],
): EligibleAddressTreeJson {
  const entries: Omit<EligibleAddressLeaf, "index">[] = []
  for (const { category, addresses } of lists) {
    for (const address of addresses) {
      const field = addressToField(address)
      entries.push({
        category,
        address: address.toLowerCase(),
        addressField: field.toString(),
        leaf: leafHash(category, field).toString(),
      })
    }
  }
  entries.sort((a, b) =>
    BigInt(a.leaf) < BigInt(b.leaf) ? -1 : BigInt(a.leaf) > BigInt(b.leaf) ? 1 : 0,
  )
  const leaves = entries.map((e, index) => ({ index, ...e }))
  const tree = new MerkleTree(leaves.map((e) => BigInt(e.leaf)))
  return {
    hash: "poseidon2",
    depth: TREE_DEPTH,
    root: tree.root.toString(),
    leafCount: leaves.length,
    leaves,
  }
}
