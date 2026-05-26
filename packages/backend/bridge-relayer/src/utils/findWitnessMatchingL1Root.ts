/**
 * Find a membership witness whose locally-computed epoch root equals the
 * root currently committed on L1's `Outbox.roots[epoch].root`.
 *
 * The Aztec node may have seen more checkpoints for an epoch than the
 * rollup has rolled up. A witness built from the node's full view of
 * `messagesInEpoch` then computes an epoch root that L1 has never seen,
 * and `portal.withdraw` reverts with `MerkleLib__InvalidRoot`. Iterating
 * truncations from the full view down to the shortest prefix that still
 * includes this message's checkpoint covers every partial-proof shape
 * L1 might be holding.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import {
  computeL2ToL1MembershipWitnessFromMessagesInEpoch,
  type L2ToL1MembershipWitness,
} from "@aztec/stdlib/messaging"
import { TxHash } from "@aztec/stdlib/tx"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { Hex } from "viem"

export type FindWitnessResult =
  | { kind: "match"; witness: L2ToL1MembershipWitness; truncatedTo: number }
  | { kind: "no-match"; checkpointCount: number }
  | { kind: "missing-data"; checkpointCount?: number }

export async function findWitnessMatchingL1Root(
  node: AztecNode,
  leaf: Fr,
  txHash: TxHash,
  l1Root: Hex,
): Promise<FindWitnessResult> {
  const { epochNumber, blockNumber } = await node.getTxReceipt(txHash)
  if (epochNumber === undefined || blockNumber === undefined) {
    return { kind: "missing-data" }
  }

  const [messagesInEpoch, block, txEffect, checkpointsData] = await Promise.all([
    node.getL2ToL1Messages(epochNumber),
    node.getBlock(blockNumber),
    node.getTxEffect(txHash),
    node.getCheckpointsDataForEpoch(epochNumber),
  ])
  if (messagesInEpoch.length === 0 || !block || !txEffect) {
    return { kind: "missing-data", checkpointCount: messagesInEpoch.length }
  }

  const checkpointIndex = checkpointsData.findIndex(
    (c) => c.checkpointNumber === block.checkpointNumber,
  )
  if (checkpointIndex === -1) {
    return { kind: "missing-data", checkpointCount: messagesInEpoch.length }
  }

  const l1RootBuf = Buffer.from(l1Root.slice(2), "hex")

  for (let n = messagesInEpoch.length; n > checkpointIndex; n--) {
    const truncated = messagesInEpoch.slice(0, n)
    const { root, leafIndex, siblingPath } = computeL2ToL1MembershipWitnessFromMessagesInEpoch(
      truncated,
      leaf,
      checkpointIndex,
      block.indexWithinCheckpoint,
      txEffect.txIndexInBlock,
    )
    if (root.toBuffer().equals(l1RootBuf)) {
      return {
        kind: "match",
        witness: { root, leafIndex, siblingPath, epochNumber },
        truncatedTo: n,
      }
    }
  }

  return { kind: "no-match", checkpointCount: messagesInEpoch.length }
}
