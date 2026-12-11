// A full node with a rolling history retention removes the world state of the blocks before a finalized one, and a
// query at a removed block fails. The light node does the same when a test asks it to (pruneHistoryBefore).
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { describe, expect, it } from "vitest"
import { lightWorld } from "./lightnode/snapshots.js"
import type { World } from "./lightnode/world.js"
import { TIMEOUT } from "./utils/index.js"

describe.skipIf(!lightWorld())("light node history pruning", () => {
  it(
    "removes the history before a finalized block, after which a query at a removed block fails",
    async () => {
      const { node, l1 } = lightWorld() as World
      await node.mineBlock()
      await node.mineBlock()
      const block = await node.getBlockNumber()
      const nullifierIndex = (at: number) =>
        node.findLeavesIndexes(BlockNumber(at), MerkleTreeId.NULLIFIER_TREE, [Fr.ZERO])

      await expect(node.pruneHistoryBefore(block)).rejects.toThrow(/past the finalized block/)

      // L1 finalizes a block two epochs of slots after it, and the checkpoint proven in it with it.
      for (let i = 0; (await node.getChainTips()).finalized.block.number < block; i++) {
        expect(i).toBeLessThan(10)
        await l1.handle(
          JSON.stringify({ jsonrpc: "2.0", id: i, method: "anvil_mine", params: ["0x20"] }),
        )
      }
      await node.pruneHistoryBefore(block)

      expect(await node.getWorldStateSyncStatus()).toMatchObject({
        latestBlockNumber: block,
        oldestHistoricBlockNumber: block,
      })
      await expect(nullifierIndex(block - 1)).rejects.toThrow()
      await expect(nullifierIndex(block)).resolves.toHaveLength(1)
    },
    TIMEOUT,
  )
})
