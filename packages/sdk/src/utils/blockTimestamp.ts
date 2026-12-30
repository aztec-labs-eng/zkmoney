import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"

/** An L2 block's timestamp (ms); `undefined` when the block cannot be read. */
export async function blockTimestampMs(
  node: Pick<AztecNode, "getBlockData">,
  blockNumber: number,
): Promise<number | undefined> {
  try {
    const block = await node.getBlockData(BlockNumber(blockNumber))
    const ts = block?.header.globalVariables.timestamp
    return ts === undefined ? undefined : Number(ts) * 1000
  } catch {
    return undefined
  }
}
