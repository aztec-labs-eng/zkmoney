import { describe, expect, it } from "vitest"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, TREE_DEPTH, ZERO_LEAF } from "../lib/eligibility/constants"
import {
  MerkleTree,
  addressToField,
  computeRoot,
  leafHash,
  zeroHashes,
} from "../lib/eligibility/imt"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { buildEligibleAddressTree, parseAddressList } from "../lib/eligibility/tree"

// Address of private key 0x1111...1111, the circuit test vector (T_ADDRESS in
// circuits/eligibility/src/main.nr).
const T_ADDRESS = "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a"

describe("parseAddressList", () => {
  it("parses, lowercases and dedupes, skipping blanks and comments", () => {
    const text = `# a comment\n\n${T_ADDRESS.toUpperCase().replace("0X", "0x")}\n${T_ADDRESS}\n`
    expect(parseAddressList(text, "list.txt")).toEqual([T_ADDRESS])
  })

  it("rejects a malformed line with its source position", () => {
    expect(() => parseAddressList("0x1234\n", "list.txt")).toThrow("list.txt:1: invalid address")
  })
})

describe("buildEligibleAddressTree", () => {
  const zkmoney = [T_ADDRESS, "0x00000000000000000000000000000000000000ff"]
  const sale = [T_ADDRESS]
  const tree = buildEligibleAddressTree([
    { category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, addresses: zkmoney },
    { category: ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT, addresses: sale },
  ])

  it("keeps one leaf per (category, address), sorted ascending by leaf value", () => {
    expect(tree.leafCount).toBe(3)
    expect(tree.depth).toBe(TREE_DEPTH)
    const values = tree.leaves.map((l) => BigInt(l.leaf))
    for (let i = 1; i < values.length; i++) expect(values[i] > values[i - 1]).toBe(true)
    expect(tree.leaves.map((l, i) => l.index === i).every(Boolean)).toBe(true)
  })

  it("hashes leaves as Poseidon2(category, address)", () => {
    for (const leaf of tree.leaves) {
      expect(BigInt(leaf.leaf)).toBe(leafHash(leaf.category, BigInt(leaf.addressField)))
      expect(BigInt(leaf.addressField)).toBe(addressToField(leaf.address))
    }
  })

  it("produces a root every leaf's inclusion proof folds back to", () => {
    const rebuilt = new MerkleTree(tree.leaves.map((l) => BigInt(l.leaf)))
    expect(rebuilt.root.toString()).toBe(tree.root)
    for (const leaf of tree.leaves) {
      expect(computeRoot(BigInt(leaf.leaf), rebuilt.proof(leaf.index))).toBe(rebuilt.root)
    }
  })

  it("precomputed layers (the tree-worker path) build an identical checker", () => {
    const layers = new MerkleTree(tree.leaves.map((l) => BigInt(l.leaf))).layers
    const fromLayers = new EligibilityChecker(tree, layers)
    const rebuilt = new EligibilityChecker(tree)
    expect(fromLayers.root).toBe(rebuilt.root)
    for (const leaf of tree.leaves) {
      expect(fromLayers.categoriesFor(leaf.address)).toEqual(rebuilt.categoriesFor(leaf.address))
      expect(fromLayers.merklePath(leaf.address, leaf.category)).toEqual(
        rebuilt.merklePath(leaf.address, leaf.category),
      )
    }
    // Truncated layers are rejected rather than silently mis-rooted.
    expect(() => new EligibilityChecker(tree, layers.slice(0, 3))).toThrow("layers")
  })

  it("uses the empty-subtree root for an empty tree", () => {
    const empty = buildEligibleAddressTree([])
    expect(empty.leafCount).toBe(0)
    expect(BigInt(empty.root)).toBe(zeroHashes(TREE_DEPTH)[TREE_DEPTH])
    expect(zeroHashes(TREE_DEPTH)[0]).toBe(ZERO_LEAF)
  })
})

describe("circuit parity", () => {
  // The circuit test matches_offchain_poseidon2_values pins these same values from the in-circuit
  // Poseidon2, so both sides hashing identically is asserted in CI on each side independently.
  it("leaf hashes match the values pinned in the Noir tests", () => {
    const addressField = addressToField(T_ADDRESS)
    expect(addressField).toBe(147896056361741740851429730701358742406088556330n)
    expect(leafHash(ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, addressField)).toBe(
      21798046535171009082358737468130292416124926330415424341605492793260020444411n,
    )
    expect(leafHash(ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT, addressField)).toBe(
      17632654969657918569751257146044654177105484087260847508586606236217816445982n,
    )
  })
})
