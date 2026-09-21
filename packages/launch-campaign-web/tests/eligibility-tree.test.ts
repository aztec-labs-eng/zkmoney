import { describe, expect, it } from "vitest"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, TREE_DEPTH, ZERO_LEAF } from "../lib/eligibility/constants"
import {
  MerkleTree,
  addressToField,
  computeRoot,
  leafHash,
  zeroHashes,
} from "../lib/eligibility/imt"
import { cacheLayers, readCachedLayers } from "../lib/eligibility/layer-cache"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { buildEligibleAddressTree, parseAddressList, treeLeafBytes } from "../lib/eligibility/tree"
import { FIELD_BYTES, findSortedIndex, packFields, unpackFields } from "../lib/eligibility/wire"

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
  const other = "0x00000000000000000000000000000000000000ff"
  const tree = buildEligibleAddressTree([
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
      addresses: [T_ADDRESS, other],
    },
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
      addresses: [T_ADDRESS],
    },
  ])
  const leaves = unpackFields(treeLeafBytes(tree))

  it("holds one leaf per (category, address), sorted ascending by value", () => {
    expect(tree.leafCount).toBe(3)
    expect(tree.depth).toBe(TREE_DEPTH)
    expect(leaves.length).toBe(3)
    for (let i = 1; i < leaves.length; i++) expect(leaves[i] > leaves[i - 1]).toBe(true)
  })

  it("hashes leaves as Poseidon2(category, address) and keeps nothing else", () => {
    const expected = [
      leafHash(ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, addressToField(T_ADDRESS)),
      leafHash(ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, addressToField(other)),
      leafHash(
        ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
        addressToField(T_ADDRESS),
      ),
    ].sort((a, b) => (a < b ? -1 : 1))
    expect(leaves).toEqual(expected)
    expect(Object.keys(tree).sort()).toEqual(["depth", "hash", "leafCount", "leavesBase64", "root"])
  })

  it("produces a root every leaf's inclusion proof folds back to", () => {
    const rebuilt = new MerkleTree(leaves)
    expect(rebuilt.root.toString()).toBe(tree.root)
    for (let i = 0; i < leaves.length; i++) {
      expect(computeRoot(leaves[i], rebuilt.proof(i))).toBe(rebuilt.root)
    }
  })

  it("uses the empty-subtree root for an empty tree", () => {
    const empty = buildEligibleAddressTree([])
    expect(empty.leafCount).toBe(0)
    expect(empty.leavesBase64).toBe("")
    expect(BigInt(empty.root)).toBe(zeroHashes(TREE_DEPTH)[TREE_DEPTH])
    expect(zeroHashes(TREE_DEPTH)[0]).toBe(ZERO_LEAF)
  })
})

describe("packed field elements", () => {
  it("round-trips the values the tree is made of", () => {
    const values = [
      ZERO_LEAF,
      1n,
      leafHash(ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, addressToField(T_ADDRESS)),
      (1n << 253n) + 7n,
      (1n << 64n) - 1n,
    ]
    const bytes = packFields(values)
    expect(bytes.byteLength).toBe(values.length * FIELD_BYTES)
    expect(unpackFields(bytes)).toEqual(values)
  })

  it("packs big-endian, so ascending values sort as ascending bytes", () => {
    expect([...packFields([258n]).slice(-3)]).toEqual([0, 1, 2])
  })

  it("rejects a body that is not a whole number of field elements", () => {
    expect(() => unpackFields(new Uint8Array(FIELD_BYTES + 1))).toThrow("multiple of 32 bytes")
  })

  it("finds a value by binary search, or reports -1", () => {
    const sorted = [2n, 4n, 6n, 8n, 10n]
    expect(sorted.map((v) => findSortedIndex(sorted, v))).toEqual([0, 1, 2, 3, 4])
    expect(findSortedIndex(sorted, 1n)).toBe(-1)
    expect(findSortedIndex(sorted, 7n)).toBe(-1)
    expect(findSortedIndex(sorted, 11n)).toBe(-1)
    expect(findSortedIndex([], 2n)).toBe(-1)
  })
})

describe("EligibilityChecker over the served leaf hashes", () => {
  // Enough addresses that the first and last leaf are two different ones, and one left out.
  const eligible = [
    T_ADDRESS,
    "0x00000000000000000000000000000000000000ff",
    "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
    "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
    "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
  ]
  const absent = "0x000000000000000000000000000000000000dead"
  const category = ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER
  const tree = buildEligibleAddressTree([{ category, addresses: eligible }])
  const payload = { root: tree.root, leaves: treeLeafBytes(tree) }
  const leaves = unpackFields(payload.leaves)
  const checker = new EligibilityChecker(payload)

  // The address whose leaf sits at each end of the sorted leaves, found the way the checker does.
  const addressAt = (index: number) =>
    eligible.find((a) => leafHash(category, addressToField(a)) === leaves[index])
  const first = addressAt(0)
  const last = addressAt(leaves.length - 1)

  it("answers membership for every eligible address, both ends included", () => {
    expect([first, last].filter(Boolean)).toHaveLength(2)
    expect(first).not.toBe(last)
    for (const address of eligible) expect(checker.categoriesFor(address)).toEqual([category])
  })

  it("denies an address that is not in the tree", () => {
    expect(checker.categoriesFor(absent)).toEqual([])
    expect(checker.merklePath(absent, category)).toBeNull()
    expect(checker.categoriesFor("not-an-address")).toEqual([])
    // Eligible for one category is not eligible for the other.
    expect(
      checker
        .categoriesFor(T_ADDRESS)
        .includes(ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT),
    ).toBe(false)
  })

  it("extracts a path that folds back to the published root", () => {
    for (const address of eligible) {
      const path = checker.merklePath(address, category)!
      expect(path.root).toBe(checker.root)
      expect(path.siblings).toHaveLength(TREE_DEPTH)
      expect(
        computeRoot(BigInt(path.leaf), {
          siblings: path.siblings.map(BigInt),
          pathIndices: path.pathIndices,
        }),
      ).toBe(BigInt(checker.root))
    }
  })

  it("rejects leaves that do not reproduce the published root", () => {
    const tampered = treeLeafBytes(tree)
    tampered[tampered.byteLength - 1] ^= 1
    expect(() => new EligibilityChecker({ root: tree.root, leaves: tampered })).toThrow(
      "eligibility tree root does not match its leaves",
    )
    // A reordering is caught the same way: the root pins the leaf sequence, not just the set.
    const swapped = packFields([
      ...leaves.slice(0, -2),
      leaves[leaves.length - 1],
      leaves[leaves.length - 2],
    ])
    expect(() => new EligibilityChecker({ root: tree.root, leaves: swapped })).toThrow(
      "eligibility tree root does not match its leaves",
    )
  })

  it("precomputed layers (the worker and cache path) build an identical checker", () => {
    const packed = new MerkleTree(leaves).layers.map(packFields)
    const fromLayers = new EligibilityChecker(payload, packed.map(unpackFields))
    expect(fromLayers.root).toBe(checker.root)
    for (const address of eligible) {
      expect(fromLayers.categoriesFor(address)).toEqual(checker.categoriesFor(address))
      expect(fromLayers.merklePath(address, category)).toEqual(
        checker.merklePath(address, category),
      )
    }
    // Truncated layers are rejected rather than silently mis-rooted.
    expect(() => new EligibilityChecker(payload, packed.slice(0, 3).map(unpackFields))).toThrow(
      "layers",
    )
  })
})

describe("layer cache", () => {
  it("misses harmlessly where IndexedDB is unavailable", async () => {
    expect(await readCachedLayers("1")).toBeNull()
    await expect(cacheLayers("1", [new Uint8Array(32)])).resolves.toBeUndefined()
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
