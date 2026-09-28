// @vitest-environment node
import { ARCHIVE_HEIGHT } from "@aztec/constants"
import { BlockNumber, CheckpointNumber } from "@aztec/foundation/branded-types"
import { computeRootFromSiblingPath, type MembershipWitness } from "@aztec/foundation/trees"
import { BlockHash } from "@aztec/stdlib/block"
import { BlockHeader } from "@aztec/stdlib/tx"
import { beforeAll, describe, expect, it, vi } from "vitest"

import {
  type ChainAnchorNode,
  archiveEmptyRoots,
  proveBlockUnderArchive,
  verifyChainAnchor,
} from "../../../src/core/services/chain/chainAnchor"
import {
  type ArchiveFixture,
  ZERO_HASH,
  buildArchive,
  hashNodes,
  leafOf,
  randomBlockHash,
} from "../../__test-helpers__/archiveFixture"

const MAX_LEAF = 2 ** ARCHIVE_HEIGHT

/** A node serving witnesses from `archive` at any reference, recording the references asked. */
function archiveNode(archive: ArchiveFixture) {
  const references: number[] = []
  const getBlockHashMembershipWitness = vi.fn(async (reference: BlockNumber, hash: BlockHash) => {
    references.push(reference)
    const index = archive.indexOf(hash.toString())
    return index === undefined ? undefined : archive.witnessFor(index)
  })
  return { node: { getBlockHashMembershipWitness }, references, getBlockHashMembershipWitness }
}

describe("proveBlockUnderArchive", () => {
  let archive: ArchiveFixture
  beforeAll(async () => {
    archive = await buildArchive(Array.from({ length: 5 }, randomBlockHash))
  })

  it("verifies a leaf of the archive and, with mustBeLast, only the last leaf", async () => {
    const { node, references } = archiveNode(archive)
    const interior = { number: 2, hash: archive.hashes[2]! }
    const last = { number: 4, hash: archive.hashes[4]! }
    await expect(
      proveBlockUnderArchive({ node, referenceBlock: 5, block: interior, root: archive.root }),
    ).resolves.toBe("verified")
    await expect(
      proveBlockUnderArchive({
        node,
        referenceBlock: 5,
        block: last,
        root: archive.root,
        mustBeLast: true,
      }),
    ).resolves.toBe("verified")
    await expect(
      proveBlockUnderArchive({
        node,
        referenceBlock: 5,
        block: interior,
        root: archive.root,
        mustBeLast: true,
      }),
    ).resolves.toBe("mismatch")
    expect(references).toEqual([5, 5, 5])
  })

  it("rejects a path for another leaf, a root off by one bit, a wrong leaf index and an absent witness", async () => {
    const { node } = archiveNode(archive)
    const block = { number: 2, hash: archive.hashes[2]! }
    const otherPath = { getBlockHashMembershipWitness: async () => archive.witnessFor(1) }
    await expect(
      proveBlockUnderArchive({ node: otherPath, referenceBlock: 5, block, root: archive.root }),
    ).resolves.toBe("mismatch")

    const flipped = archive.root.slice(0, -1) + (archive.root.endsWith("0") ? "1" : "0")
    await expect(
      proveBlockUnderArchive({ node, referenceBlock: 5, block, root: flipped }),
    ).resolves.toBe("mismatch")

    await expect(
      proveBlockUnderArchive({
        node,
        referenceBlock: 5,
        block: { number: 3, hash: block.hash },
        root: archive.root,
      }),
    ).resolves.toBe("mismatch")

    await expect(
      proveBlockUnderArchive({
        node,
        referenceBlock: 5,
        block: { number: 2, hash: randomBlockHash() },
        root: archive.root,
      }),
    ).resolves.toBe("mismatch")
  })

  it("propagates a node throw", async () => {
    const node = {
      getBlockHashMembershipWitness: async () => {
        throw new Error("world state gone")
      },
    }
    await expect(
      proveBlockUnderArchive({
        node,
        referenceBlock: 5,
        block: { number: 2, hash: archive.hashes[2]! },
        root: archive.root,
      }),
    ).rejects.toThrow("world state gone")
  })

  it("rejects an inflated block number before any node call, accepts the one-past reference, rejects beyond", async () => {
    const { node, getBlockHashMembershipWitness } = archiveNode(archive)
    const inflated = { number: 2 + MAX_LEAF, hash: archive.hashes[2]! }
    const replay = {
      getBlockHashMembershipWitness: vi.fn(async () => {
        const w = archive.witnessFor(2)
        return {
          ...w,
          leafIndex: BigInt(2 + MAX_LEAF),
          siblingPath: w.siblingPath,
        } as unknown as MembershipWitness<typeof ARCHIVE_HEIGHT>
      }),
    }
    await expect(
      proveBlockUnderArchive({
        node: replay,
        referenceBlock: 5,
        block: inflated,
        root: archive.root,
      }),
    ).resolves.toBe("mismatch")
    expect(replay.getBlockHashMembershipWitness).not.toHaveBeenCalled()

    const block = { number: 2, hash: archive.hashes[2]! }
    await expect(
      proveBlockUnderArchive({ node, referenceBlock: MAX_LEAF, block, root: archive.root }),
    ).resolves.toBe("verified")
    expect(getBlockHashMembershipWitness).toHaveBeenCalledTimes(1)
    await expect(
      proveBlockUnderArchive({ node, referenceBlock: MAX_LEAF + 1, block, root: archive.root }),
    ).resolves.toBe("mismatch")
    expect(getBlockHashMembershipWitness).toHaveBeenCalledTimes(1)
  })

  it("rejects the empty leaf before any node call although its path and right siblings verify", async () => {
    const small = await buildArchive(Array.from({ length: 3 }, randomBlockHash))
    const empty = await archiveEmptyRoots()
    for (const slot of [3, 7]) {
      // The premise: an empty slot has a valid membership path whose right siblings are empty roots.
      const witness = small.witnessFor(slot)
      const path = witness.siblingPath.map((f) => f.toBuffer())
      const recomputed = await computeRootFromSiblingPath(leafOf(ZERO_HASH), path, slot, hashNodes)
      expect("0x" + recomputed.toString("hex")).toBe(small.root)
      for (let level = 0; level < ARCHIVE_HEIGHT; level++) {
        if (((slot >>> level) & 1) === 0) expect(path[level]!.equals(empty[level]!)).toBe(true)
      }

      const { node, getBlockHashMembershipWitness } = archiveNode(small)
      const block = { number: slot, hash: ZERO_HASH }
      await expect(
        proveBlockUnderArchive({ node, referenceBlock: 4, block, root: small.root }),
      ).resolves.toBe("mismatch")
      await expect(
        proveBlockUnderArchive({
          node,
          referenceBlock: 4,
          block,
          root: small.root,
          mustBeLast: true,
        }),
      ).resolves.toBe("mismatch")
      expect(getBlockHashMembershipWitness).not.toHaveBeenCalled()
    }
  })

  it("every encoding of zero is the empty leaf, and a string that is no field element proves nothing", async () => {
    const small = await buildArchive(Array.from({ length: 3 }, randomBlockHash))
    const { node, getBlockHashMembershipWitness } = archiveNode(small)
    for (const hash of ["0x0", "0x00", "0", "0x" + "0".repeat(63), "not a hash"]) {
      const block = { number: 3, hash }
      await expect(
        proveBlockUnderArchive({
          node,
          referenceBlock: 4,
          block,
          root: small.root,
          mustBeLast: true,
        }),
      ).resolves.toBe("mismatch")
    }
    expect(getBlockHashMembershipWitness).not.toHaveBeenCalled()
  })
})

describe("verifyChainAnchor", () => {
  /**
   * Eight blocks: checkpoint 1 = blocks 0..3, checkpoint 2 = blocks 4..5, checkpoint 3 = blocks 6..7.
   * Block 6's header is real, so its hash is the leaf at 6 and its `lastArchive` is L1's proven archive.
   */
  let archive: ArchiveFixture
  /** L1's archive at genesis: block 0's hash as the only leaf. */
  let genesis: ArchiveFixture
  let header6: BlockHeader
  let provenArchive: string
  beforeAll(async () => {
    header6 = BlockHeader.random()
    provenArchive = header6.lastArchive.root.toString()
    const hashes = Array.from({ length: 8 }, randomBlockHash)
    hashes[6] = (await header6.hash()).toString()
    archive = await buildArchive(hashes)
    genesis = await buildArchive([hashes[0]!])
  })

  const checkpoints: Record<number, { startBlock: number; blockCount: number }> = {
    1: { startBlock: 0, blockCount: 4 },
    2: { startBlock: 4, blockCount: 2 },
    3: { startBlock: 6, blockCount: 2 },
  }

  function fakeNode(
    overrides: Partial<{
      blockData: (n: number) => unknown
      checkpoint: (n: number) => unknown
    }> = {},
  ) {
    const { node: witnesses, references } = archiveNode(archive)
    const getCheckpoint = vi.fn(async (n: CheckpointNumber) =>
      overrides.checkpoint
        ? overrides.checkpoint(n)
        : checkpoints[n]
        ? { ...checkpoints[n], number: n }
        : undefined,
    )
    const getBlockData = vi.fn(async (n: BlockNumber) => {
      if (overrides.blockData) return overrides.blockData(n)
      const hash = archive.hashes[n]
      if (!hash) return undefined
      return {
        header: n === 6 ? header6 : BlockHeader.random(),
        blockHash: BlockHash.fromString(hash),
        checkpointNumber: n < 4 ? 1 : n < 6 ? 2 : 3,
      }
    })
    const node = { ...witnesses, getCheckpoint, getBlockData } as unknown as ChainAnchorNode
    return {
      node,
      references,
      getCheckpoint,
      getBlockData,
      witness: witnesses.getBlockHashMembershipWitness,
    }
  }

  const tipsAt = (Cc: number, Lc: number, hash = archive.hashes[Lc]!) => ({
    checkpointed: {
      block: { number: Lc, hash },
      checkpoint: { number: Cc, hash: "0x" + "11".repeat(32) },
    },
    // The node's own proven tip is never consulted: deliberately nonsense.
    proven: {
      block: { number: 999, hash: "0x" + "22".repeat(32) },
      checkpoint: { number: 999, hash: "0x" + "33".repeat(32) },
    },
  })

  const observationAt = (Cp: number, Cc: number, pending = Cc, root = archive.root) => ({
    provenCheckpoint: Cp,
    provenArchive,
    pendingCheckpoint: pending,
    archiveOfCheckpoint: root,
  })

  it("0 < Cp < Cc: pins the proven block through the authenticated next header, at reference Lc + 1", async () => {
    const { node, references, getCheckpoint } = fakeNode()
    const result = await verifyChainAnchor({
      node,
      tips: tipsAt(3, 7),
      observation: observationAt(2, 3, 4),
    })
    expect(result).toEqual({
      kind: "verified",
      anchor: {
        checkpoint: 3,
        lastLeaf: 7,
        hash: archive.hashes[7],
        root: archive.root,
        atPendingTip: false,
        provenBlock: 5,
      },
    })
    expect(new Set(references)).toEqual(new Set([8]))
    expect(getCheckpoint).toHaveBeenCalledWith(2)
  })

  it("atPendingTip reflects Cc === pendingCheckpoint", async () => {
    const { node } = fakeNode()
    const result = await verifyChainAnchor({
      node,
      tips: tipsAt(3, 7),
      observation: observationAt(2, 3, 3),
    })
    expect(result).toMatchObject({ kind: "verified", anchor: { atPendingTip: true } })
  })

  it("Cp == Cc pins Lc with one witness; Cp == 0 pins genesis with one witness and no getCheckpoint", async () => {
    const same = fakeNode()
    await expect(
      verifyChainAnchor({ node: same.node, tips: tipsAt(3, 7), observation: observationAt(3, 3) }),
    ).resolves.toMatchObject({
      anchor: { provenBlock: 7 },
    })
    expect(same.witness).toHaveBeenCalledTimes(1)

    const genesis = fakeNode()
    await expect(
      verifyChainAnchor({
        node: genesis.node,
        tips: tipsAt(3, 7),
        observation: observationAt(0, 3),
      }),
    ).resolves.toMatchObject({
      anchor: { provenBlock: 0 },
    })
    expect(genesis.witness).toHaveBeenCalledTimes(1)
    expect(genesis.getCheckpoint).not.toHaveBeenCalled()
  })

  it("Cp > Cc pins no proven block; Cc == 0 verifies without any node call", async () => {
    const ahead = fakeNode()
    const result = await verifyChainAnchor({
      node: ahead.node,
      tips: tipsAt(3, 7),
      observation: observationAt(5, 3, 5),
    })
    expect(result).toMatchObject({ kind: "verified" })
    expect((result as { anchor: { provenBlock?: number } }).anchor.provenBlock).toBeUndefined()

    const none = fakeNode()
    await expect(
      verifyChainAnchor({
        node: none.node,
        tips: tipsAt(0, 0),
        observation: observationAt(0, 0, 0, genesis.root),
      }),
    ).resolves.toMatchObject({
      kind: "verified",
      anchor: { checkpoint: 0, provenBlock: 0, hash: archive.hashes[0], root: genesis.root },
    })
    expect(none.witness).not.toHaveBeenCalled()
    expect(none.getBlockData).not.toHaveBeenCalled()
  })

  it("Cc == 0 proves block 0's hash the only leaf under L1's root: another hash, or a root holding more, is a checkpointed mismatch", async () => {
    const other = randomBlockHash()
    const { node, witness } = fakeNode()
    await expect(
      verifyChainAnchor({
        node,
        tips: tipsAt(0, 0, other),
        observation: observationAt(0, 0, 0, genesis.root),
      }),
    ).resolves.toEqual({
      kind: "mismatch",
      what: "checkpointed",
      expected: genesis.root,
      got: other,
    })
    await expect(
      verifyChainAnchor({ node, tips: tipsAt(0, 0), observation: observationAt(0, 0) }),
    ).resolves.toMatchObject({ kind: "mismatch", what: "checkpointed", expected: archive.root })
    expect(witness).not.toHaveBeenCalled()
  })

  it("Cc == 0 is bounded at block 0: an inflated tip is a mismatch, and the proven block is pinned only with L1 at genesis too", async () => {
    const inflated = fakeNode()
    await expect(
      verifyChainAnchor({
        node: inflated.node,
        tips: tipsAt(0, 5),
        observation: observationAt(0, 0),
      }),
    ).resolves.toMatchObject({
      kind: "mismatch",
      what: "checkpointed",
      expected: "block 0",
      got: "5",
    })
    expect(inflated.witness).not.toHaveBeenCalled()

    const behind = fakeNode()
    const result = await verifyChainAnchor({
      node: behind.node,
      tips: tipsAt(0, 0),
      observation: observationAt(2, 0, 3, genesis.root),
    })
    expect(result).toMatchObject({
      kind: "verified",
      anchor: { checkpoint: 0, lastLeaf: 0, atPendingTip: false },
    })
    expect((result as { anchor: { provenBlock?: number } }).anchor.provenBlock).toBeUndefined()
  })

  it("a tip hash that is zero in any encoding, or no field element, is a checkpointed mismatch before any node call", async () => {
    for (const hash of ["0x0", "0x00", "0", "not a hash"]) {
      const { node, witness } = fakeNode()
      await expect(
        verifyChainAnchor({ node, tips: tipsAt(3, 7, hash), observation: observationAt(2, 3) }),
      ).resolves.toMatchObject({
        kind: "mismatch",
        what: "checkpointed",
        expected: "a block hash",
        got: hash,
      })
      expect(witness).not.toHaveBeenCalled()
    }
  })

  it("no archive on L1 for Cc, or an inflated Lc, is a checkpointed mismatch before any node call", async () => {
    const { node, witness } = fakeNode()
    await expect(
      verifyChainAnchor({
        node,
        tips: tipsAt(3, 7),
        observation: { ...observationAt(2, 3), archiveOfCheckpoint: undefined },
      }),
    ).resolves.toMatchObject({ kind: "mismatch", what: "checkpointed" })
    await expect(
      verifyChainAnchor({
        node,
        tips: tipsAt(3, 7 + MAX_LEAF, archive.hashes[7]),
        observation: observationAt(2, 3),
      }),
    ).resolves.toMatchObject({ kind: "mismatch", what: "checkpointed" })
    expect(witness).not.toHaveBeenCalled()
  })

  it("a tip hash the archive lacks, or an interior tip, is a checkpointed mismatch", async () => {
    const { node } = fakeNode()
    await expect(
      verifyChainAnchor({
        node,
        tips: tipsAt(3, 7, randomBlockHash()),
        observation: observationAt(2, 3),
      }),
    ).resolves.toMatchObject({
      kind: "mismatch",
      what: "checkpointed",
    })
    await expect(
      verifyChainAnchor({ node, tips: tipsAt(3, 6), observation: observationAt(2, 3) }),
    ).resolves.toMatchObject({
      kind: "mismatch",
      what: "checkpointed",
    })
  })

  it("a proven block the archive lacks is a proven mismatch", async () => {
    const { node } = fakeNode({
      blockData: (n) =>
        n === 5
          ? { header: BlockHeader.random(), blockHash: BlockHash.random(), checkpointNumber: 2 }
          : undefined,
    })
    await expect(
      verifyChainAnchor({ node, tips: tipsAt(3, 7), observation: observationAt(2, 3) }),
    ).resolves.toMatchObject({
      kind: "mismatch",
      what: "proven",
    })
  })

  it("boundary mismatches: unknown checkpoint, unknown block, out-of-range Lp, header hashing elsewhere, lastArchive off", async () => {
    const expectBoundary = async (node: ChainAnchorNode, observation = observationAt(2, 3)) =>
      expect(verifyChainAnchor({ node, tips: tipsAt(3, 7), observation })).resolves.toMatchObject({
        kind: "mismatch",
        what: "boundary",
      })

    await expectBoundary(fakeNode({ checkpoint: () => undefined }).node)
    await expectBoundary(
      fakeNode({
        blockData: (n) =>
          n === 5
            ? undefined
            : {
                header: BlockHeader.random(),
                blockHash: BlockHash.fromString(archive.hashes[n]!),
                checkpointNumber: 3,
              },
      }).node,
    )
    await expectBoundary(
      fakeNode({ checkpoint: () => ({ startBlock: 4, blockCount: MAX_LEAF }) }).node,
    )
    await expectBoundary(fakeNode({ checkpoint: () => ({ startBlock: 4, blockCount: 4 }) }).node) // Lp + 1 past Lc
    await expectBoundary(
      fakeNode({
        blockData: (n) => ({
          header: BlockHeader.random(),
          blockHash: BlockHash.fromString(archive.hashes[n]!),
          checkpointNumber: 3,
        }),
      }).node,
    )
    await expectBoundary(fakeNode().node, {
      ...observationAt(2, 3),
      provenArchive: randomBlockHash(),
    })
  })

  it("propagates a node throw from any call", async () => {
    const { node } = fakeNode({
      checkpoint: () => {
        throw new Error("rpc down")
      },
    })
    await expect(
      verifyChainAnchor({ node, tips: tipsAt(3, 7), observation: observationAt(2, 3) }),
    ).rejects.toThrow("rpc down")
  })
})
