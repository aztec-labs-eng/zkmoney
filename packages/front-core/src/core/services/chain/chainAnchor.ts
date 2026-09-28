// Archive proofs that pin the node's chain to L1. A block is proven a leaf of an archive root L1
// committed with the node's own membership witness and the wallet's own hashing, so a node cannot
// forge a path for a hash L1 never saw. `verifyChainAnchor` proves the node's checkpointed tip is the
// last leaf of L1's archive for that checkpoint and locates L1's proven boundary on the node.

import { ARCHIVE_HEIGHT } from "@aztec/constants"
import { BlockNumber, CheckpointNumber } from "@aztec/foundation/branded-types"
import { Fr } from "@aztec/foundation/curves/bn254"
import { MerkleTreeCalculator, computeRootFromSiblingPath } from "@aztec/foundation/trees"
import { BlockHash, type L2Tips } from "@aztec/stdlib/block"
import { computeMerkleHash } from "@aztec/stdlib/hash"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import type { RollupObservation } from "@obsidion/sdk"

export type ChainAnchorNode = Pick<
  AztecNode,
  "getBlockHashMembershipWitness" | "getCheckpoint" | "getBlockData"
>

/** The largest valid leaf index is `2^ARCHIVE_HEIGHT − 1`; a reference block may be one past it. */
const MAX_LEAF = 2 ** ARCHIVE_HEIGHT

export const isValidLeafIndex = (n: number) => Number.isInteger(n) && n >= 0 && n < MAX_LEAF
export const isValidReferenceBlock = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_LEAF

export const hashNodes = async (left: Buffer, right: Buffer): Promise<Buffer> =>
  (await computeMerkleHash(Fr.fromBuffer(left), Fr.fromBuffer(right))).toBuffer()

/** The hash as a leaf. Undefined for a string that is no field element, and for every encoding of zero: the empty leaf. */
const parseLeaf = (hash: string): BlockHash | undefined => {
  try {
    const parsed = BlockHash.fromString(hash)
    return parsed.isZero() ? undefined : parsed
  } catch {
    return undefined
  }
}

let emptyRoots: Promise<Buffer[]> | undefined

/** The empty-subtree root at each level `0 … ARCHIVE_HEIGHT − 1`, computed once. */
export function archiveEmptyRoots(): Promise<Buffer[]> {
  emptyRoots ??= Promise.all(
    Array.from({ length: ARCHIVE_HEIGHT }, async (_, level) => {
      const calculator = await MerkleTreeCalculator.create(level, undefined, hashNodes)
      return calculator.computeTreeRoot([])
    }),
  )
  return emptyRoots
}

const toHex = (buffer: Buffer) => "0x" + buffer.toString("hex")
const normalizeHash = (hash: string) => hash.toLowerCase()

export interface BlockRef {
  number: number
  /** `0x`-prefixed hex. */
  hash: string
}

/**
 * Prove `block` a leaf of `root` with a witness asked at `referenceBlock`. With `mustBeLast`, every
 * right-hand sibling on the path must be the empty-subtree root of its level, so no leaf follows the
 * block. Range checks and the empty-leaf check run before any node call. Node errors propagate.
 */
export async function proveBlockUnderArchive({
  node,
  referenceBlock,
  block,
  root,
  mustBeLast = false,
}: {
  node: Pick<ChainAnchorNode, "getBlockHashMembershipWitness">
  referenceBlock: number
  block: BlockRef
  root: string
  mustBeLast?: boolean
}): Promise<"verified" | "mismatch"> {
  if (!isValidLeafIndex(block.number) || !isValidReferenceBlock(referenceBlock)) return "mismatch"
  const leaf = parseLeaf(block.hash)
  if (!leaf) return "mismatch"

  const witness = await node.getBlockHashMembershipWitness(BlockNumber(referenceBlock), leaf)
  if (!witness) return "mismatch"
  if (witness.leafIndex !== BigInt(block.number)) return "mismatch"
  const path = witness.siblingPath.map((f) => f.toBuffer())
  if (path.length !== ARCHIVE_HEIGHT) return "mismatch"

  const recomputed = await computeRootFromSiblingPath(
    leaf.toBuffer(),
    path,
    block.number,
    hashNodes,
  )
  if (toHex(recomputed) !== normalizeHash(root)) return "mismatch"

  if (mustBeLast) {
    const empty = await archiveEmptyRoots()
    for (let level = 0; level < ARCHIVE_HEIGHT; level++) {
      const isLeftChild = ((block.number >>> level) & 1) === 0
      if (isLeftChild && !path[level]!.equals(empty[level]!)) return "mismatch"
    }
  }
  return "verified"
}

export interface ChainAnchor {
  /** The node's checkpointed checkpoint `Cc`, verified against L1's archive for it. */
  checkpoint: number
  /** Its last block `Lc`, proven the last leaf of `root`. */
  lastLeaf: number
  hash: string
  /** L1's archive root for `checkpoint`. */
  root: string
  /** `checkpoint` is L1's pending checkpoint in the same observation: `root` is L1's whole chain. */
  atPendingTip: boolean
  /** The last block of L1's proven checkpoint, located on the node; undefined when the node has not checkpointed it yet. */
  provenBlock?: number
}

export type ChainAnchorMismatch = {
  kind: "mismatch"
  what: "checkpointed" | "proven" | "boundary"
  expected: string
  got: string
}

export type ChainAnchorResult = { kind: "verified"; anchor: ChainAnchor } | ChainAnchorMismatch

const mismatch = (
  what: ChainAnchorMismatch["what"],
  expected: string,
  got: string,
): ChainAnchorMismatch => ({
  kind: "mismatch",
  what,
  expected,
  got,
})

/**
 * Anchor the node's chain under L1's archive for its checkpointed checkpoint. Every witness is asked
 * at `Lc + 1`, so the node opens world state at most one checkpoint old. Node errors propagate.
 */
export async function verifyChainAnchor({
  node,
  tips,
  observation,
}: {
  node: ChainAnchorNode
  tips: Pick<L2Tips, "checkpointed">
  observation: Pick<
    RollupObservation,
    "provenCheckpoint" | "provenArchive" | "pendingCheckpoint" | "archiveOfCheckpoint"
  >
}): Promise<ChainAnchorResult> {
  const Cc = tips.checkpointed.checkpoint.number
  const Lc = tips.checkpointed.block.number
  const root = observation.archiveOfCheckpoint
  const atPendingTip = Cc === observation.pendingCheckpoint
  if (root === undefined)
    return mismatch("checkpointed", `archive for checkpoint ${Cc}`, "none on L1")
  const tipLeaf = parseLeaf(tips.checkpointed.block.hash)
  if (!tipLeaf) return mismatch("checkpointed", "a block hash", tips.checkpointed.block.hash)
  const Hc = tipLeaf.toString()
  if (Cc === 0) {
    // Genesis holds block 0 alone: its hash is the one leaf under L1's root, proven without a
    // witness, and the anchor is bounded there whatever the node reports.
    if (Lc !== 0) return mismatch("checkpointed", "block 0", String(Lc))
    const recomputed = await computeRootFromSiblingPath(
      tipLeaf.toBuffer(),
      await archiveEmptyRoots(),
      0,
      hashNodes,
    )
    if (toHex(recomputed) !== normalizeHash(root)) return mismatch("checkpointed", root, Hc)
    const provenBlock = observation.provenCheckpoint === 0 ? 0 : undefined
    return {
      kind: "verified",
      anchor: { checkpoint: 0, lastLeaf: 0, hash: Hc, root, atPendingTip, provenBlock },
    }
  }

  if (!isValidLeafIndex(Lc))
    return mismatch("checkpointed", `block in [0, ${MAX_LEAF})`, String(Lc))
  const reference = Lc + 1
  const tip = await proveBlockUnderArchive({
    node,
    referenceBlock: reference,
    block: { number: Lc, hash: Hc },
    root,
    mustBeLast: true,
  })
  if (tip !== "verified") return mismatch("checkpointed", root, Hc)

  const Cp = observation.provenCheckpoint
  let provenBlock: number | undefined
  if (Cp === 0) {
    provenBlock = 0
  } else if (Cp === Cc) {
    provenBlock = Lc
  } else if (Cp < Cc) {
    const checkpoint = await node.getCheckpoint(CheckpointNumber(Cp))
    if (!checkpoint) return mismatch("boundary", `checkpoint ${Cp}`, "unknown to the node")
    const Lp = checkpoint.startBlock + checkpoint.blockCount - 1
    if (!isValidLeafIndex(Lp) || Lp + 1 > Lc)
      return mismatch("boundary", `proven block below ${Lc}`, String(Lp))
    const proven = await node.getBlockData(BlockNumber(Lp))
    if (!proven) return mismatch("boundary", `block ${Lp}`, "unknown to the node")
    const Hp = proven.blockHash.toString()
    const provenLeaf = await proveBlockUnderArchive({
      node,
      referenceBlock: reference,
      block: { number: Lp, hash: Hp },
      root,
    })
    if (provenLeaf !== "verified") return mismatch("proven", root, Hp)

    const next = await node.getBlockData(BlockNumber(Lp + 1))
    if (!next) return mismatch("boundary", `block ${Lp + 1}`, "unknown to the node")
    const nextHash = next.blockHash.toString()
    if ((await next.header.hash()).toString() !== nextHash)
      return mismatch("boundary", nextHash, "a header hashing elsewhere")
    const nextLeaf = await proveBlockUnderArchive({
      node,
      referenceBlock: reference,
      block: { number: Lp + 1, hash: nextHash },
      root,
    })
    if (nextLeaf !== "verified") return mismatch("boundary", root, nextHash)
    const lastArchive = next.header.lastArchive.root.toString()
    if (lastArchive !== normalizeHash(observation.provenArchive))
      return mismatch("boundary", observation.provenArchive, lastArchive)
    provenBlock = Lp
  }

  return {
    kind: "verified",
    anchor: { checkpoint: Cc, lastLeaf: Lc, hash: Hc, root, atPendingTip, provenBlock },
  }
}
