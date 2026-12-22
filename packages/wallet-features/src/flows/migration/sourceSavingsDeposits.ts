import type { OxideEnvTuple, SourceSavingsMove } from "@obsidion/core/types"
import {
  deploymentScanRange,
  refundableSavingsDeposits,
  type FieldLike,
  type Page,
  type SourceChain,
} from "@obsidion/front-core/headless"
import type { Address, PublicClient } from "viem"

/**
 * Recover the deposits of Savings moves between the retired rollup's tokens. Only another Aztec
 * generation's session reads its moves' burns.
 */
export async function sourceSavingsDeposits(o: {
  page: Pick<Page, "config" | "chain">
  chain: SourceChain
  tuple: OxideEnvTuple
  sourceTuples: readonly OxideEnvTuple[]
  publicClient: PublicClient
  masterSecret: FieldLike
  scanHead: bigint
  onUnverified?: (move: SourceSavingsMove) => void
}) {
  if (o.chain.kind !== "generation") return []
  const { session } = o.chain
  const moves: SourceSavingsMove[] = []
  for (const tuple of o.sourceTuples) {
    if (tuple.rollupVersion !== o.tuple.rollupVersion) continue
    moves.push(...(await session.savingsMoves({ tuple })))
  }
  const range = await deploymentScanRange(o.publicClient, o.tuple, o.scanHead)
  return refundableSavingsDeposits({
    publicClient: o.publicClient,
    portal: o.tuple.portal as Address,
    recipient: session.address,
    masterSecret: o.masterSecret,
    moves,
    fromBlock: range.fromBlock,
    head: range.toBlock,
    onUnverified: o.onUnverified,
  })
}
