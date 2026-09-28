/**
 * A genuine `ARCHIVE_HEIGHT` archive for proof tests: the leaves sit at indexes 0..n-1 of a small tree
 * built with the upstream calculator and hasher, folded up to full height with the empty-subtree roots,
 * so every witness is what a real node would serve for that archive.
 */
import { ARCHIVE_HEIGHT } from "@aztec/constants"
import { Fr } from "@aztec/foundation/curves/bn254"
import { MembershipWitness, MerkleTreeCalculator } from "@aztec/foundation/trees"
import type { Tuple } from "@aztec/foundation/serialize"
import { BlockHash } from "@aztec/stdlib/block"

import { archiveEmptyRoots, hashNodes } from "../../src/core/services/chain/chainAnchor"

export { hashNodes }

export const randomBlockHash = () => BlockHash.random().toString()
export const leafOf = (hash: string) => BlockHash.fromString(hash).toBuffer()
export const ZERO_HASH = BlockHash.ZERO.toString()

export interface ArchiveFixture {
  root: string
  hashes: string[]
  /** The witness a node serves for leaf `index` (an empty slot when `index >= hashes.length`). */
  witnessFor(index: number): MembershipWitness<typeof ARCHIVE_HEIGHT>
  indexOf(hash: string): number | undefined
}

export async function buildArchive(hashes: string[], smallHeight = 4): Promise<ArchiveFixture> {
  if (hashes.length > 2 ** smallHeight) throw new Error("too many leaves for the small tree")
  const calculator = await MerkleTreeCalculator.create(smallHeight, undefined, hashNodes)
  const tree = await calculator.computeTree(hashes.map(leafOf))
  const empty = await archiveEmptyRoots()
  let root = tree.root
  for (let level = smallHeight; level < ARCHIVE_HEIGHT; level++)
    root = await hashNodes(root, empty[level]!)
  const byHash = new Map(hashes.map((hash, index) => [hash.toLowerCase(), index]))
  return {
    root: "0x" + root.toString("hex"),
    hashes,
    witnessFor(index) {
      const path = [...tree.getSiblingPath(index), ...empty.slice(smallHeight)].map((b) =>
        Fr.fromBuffer(b),
      )
      return new MembershipWitness(
        ARCHIVE_HEIGHT,
        BigInt(index),
        path as Tuple<Fr, typeof ARCHIVE_HEIGHT>,
      )
    },
    indexOf(hash) {
      return byHash.get(hash.toLowerCase())
    },
  }
}
