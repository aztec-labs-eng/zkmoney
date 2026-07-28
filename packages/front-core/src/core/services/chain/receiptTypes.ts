// Shared receipt shape for reorg-aware code. Receipts stay structural — platform layers adapt a
// real node client to ReorgNodeLike — while chain tips ride the node's own L2Tips type, which
// every adapter can pass through untouched.

import type { L2Tips } from "@aztec/stdlib/block"

/** v5 six-tier tx status. Mirrors @aztec TxStatus values without importing them. */
export type L2TxTier = "dropped" | "pending" | "proposed" | "checkpointed" | "proven" | "finalized"

/** Tx receipt as reorg code consumes it. `status` may carry unknown future values. */
export interface ReorgTxReceiptLike {
  status: L2TxTier | string
  blockNumber?: number
  blockHash?: string
  /**
   * Execution outcome of an included/finalized tx. "reverted" is terminal-failed regardless of
   * tier; undefined (adapter lacks the field) can never vouch a failed row back to SUCCESS.
   */
  executionResult?: "success" | "reverted"
}

/** Tiers where the tx is in a block (reorg-able until finalized). */
export const INCLUDED_TIERS: ReadonlySet<string> = new Set(["proposed", "checkpointed", "proven"])

/** Included/finalized but the tx itself failed on-chain — terminal regardless of tier. */
export function isRevertedInclusion(receipt: ReorgTxReceiptLike): boolean {
  const status = receipt.status
  return (
    receipt.executionResult === "reverted" && (status === "finalized" || INCLUDED_TIERS.has(status))
  )
}

/**
 * The receipt's block differs from the last-known anchor — the tx moved to a new block.
 * Hash is compared as well as number: after a reorg the sequencer typically re-includes the
 * tx at the SAME height on the new chain, which only the hash reveals.
 */
export function hasBlockMoved(
  stored: { blockNumber?: number; blockHash?: string },
  fromReceipt: { blockNumber?: number; blockHash?: string },
): boolean {
  const numberMoved =
    stored.blockNumber !== undefined &&
    fromReceipt.blockNumber !== undefined &&
    stored.blockNumber !== fromReceipt.blockNumber
  const hashMoved =
    stored.blockHash !== undefined &&
    fromReceipt.blockHash !== undefined &&
    stored.blockHash !== fromReceipt.blockHash
  return numberMoved || hashMoved
}

/** Minimal node surface for receipt lookups. */
export interface ReorgNodeLike {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
}

/** Highest → lowest, so the first tip covering an anchor is that anchor's tier. */
const TIER_ORDER = ["finalized", "proven", "checkpointed", "proposed"] as const

/** Height a tier's tip points at. `proposed` is a bare block id; the confirmed tiers nest one. */
function tipHeight(tips: L2Tips, tier: (typeof TIER_ORDER)[number]): number | undefined {
  const block = tier === "proposed" ? tips.proposed : tips[tier]?.block
  return block?.number
}

/**
 * The anchor's tier, or undefined when the chain has not reached it yet.
 * Tier progress is a property of the chain, so this replaces a per-payment receipt read.
 */
export function tierForAnchor(tips: L2Tips, anchorBlock: number): L2TxTier | undefined {
  for (const tier of TIER_ORDER) {
    const height = tipHeight(tips, tier)
    if (height !== undefined && anchorBlock <= height) return tier
  }
  return undefined
}
