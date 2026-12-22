import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"

type ReferenceNode = Pick<AztecNode, "getChainId" | "getSyncedL1Timestamp">

export function nodeCapacityReference(
  pickNode: () => ReferenceNode,
): () => Promise<{ l1ChainId: number; l1Timestamp: bigint | undefined }> {
  const chainIds = new WeakMap<ReferenceNode, number>()
  const chainIdOf = async (node: ReferenceNode) => {
    const cached = chainIds.get(node)
    if (cached !== undefined) return cached
    const l1ChainId = await node.getChainId()
    chainIds.set(node, l1ChainId)
    return l1ChainId
  }
  return async () => {
    const node = pickNode()
    const [l1ChainId, l1Timestamp] = await Promise.all([
      chainIdOf(node),
      node.getSyncedL1Timestamp(),
    ])
    return { l1ChainId, l1Timestamp }
  }
}
