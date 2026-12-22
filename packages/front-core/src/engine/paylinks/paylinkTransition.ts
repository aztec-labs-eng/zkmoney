import type { PaylinkTransaction } from "../../types/transactions"
import type { DomainRecord } from "../operations/operationTransition"

type RefundKind = NonNullable<PaylinkTransaction["refundKind"]>

export type PaylinkRecord = DomainRecord<{
  id: string
  timestamp: number
  operationId?: string
  txHash?: string
  networkId?: string
  kind?: PaylinkTransaction["kind"]
  amountAtomic: bigint
  token?: PaylinkTransaction["token"]
  tokenAddress?: string
  flavor: PaylinkTransaction["flavor"]
  payToEmailSecret: string
  fallbackSecret?: string
  obsidionAccountAddress?: string
  partialAddress?: string
  from?: string
  to?: string
  memo?: string
  fromClaimable?: number
  untilClaimable?: number
  refundableUntil?: number
  paylink?: string
  isClaimed?: boolean
  claimedAt?: number
  claimedBy?: "self" | "chain"
  isRefunded?: boolean
  refundTxHash?: string
  refundKind?: RefundKind
  isMigrated?: boolean
  reorgEpoch?: number
}>

export type PaylinkEvent =
  | { type: "sent"; txHash: string }
  | { type: "funded"; paylink: string }
  | { type: "claimed"; at: number; epoch?: number; refundInFlight: boolean; by: "self" | "chain" }
  | { type: "unclaimed"; epoch?: number }
  | { type: "refundSubmitted"; refundTxHash: string; refundKind: RefundKind }
  | { type: "refunded"; refundTxHash?: string; refundKind?: RefundKind }
  | { type: "refundDropped"; refundTxHash: string }
  | { type: "migrated" }

const FENCED: ReadonlySet<PaylinkEvent["type"]> = new Set(["claimed", "unclaimed"])

export function paylinkTransition(
  link: PaylinkRecord,
  event: PaylinkEvent,
): PaylinkRecord | undefined {
  if (link.isMigrated) return undefined
  if (
    FENCED.has(event.type) &&
    ((event as { epoch?: number }).epoch ?? 0) !== (link.reorgEpoch ?? 0)
  )
    return undefined
  switch (event.type) {
    case "sent":
      if (!event.txHash || (link.txHash && link.txHash !== event.txHash)) return undefined
      return link.txHash ? undefined : { ...link, txHash: event.txHash }
    case "funded":
      if (!link.txHash || link.isClaimed || link.isRefunded || link.paylink === event.paylink)
        return undefined
      return { ...link, paylink: event.paylink }
    case "claimed": {
      if (link.isRefunded || link.refundTxHash || event.refundInFlight) return undefined
      const self = event.by === "self"
      if (link.isClaimed) {
        return self && link.claimedBy !== "self"
          ? { ...link, claimedBy: "self", paylink: undefined }
          : undefined
      }
      return {
        ...link,
        isClaimed: true,
        claimedAt: link.claimedAt ?? event.at,
        claimedBy: self ? "self" : link.claimedBy ?? event.by,
        ...(self ? { paylink: undefined } : {}),
      }
    }
    case "unclaimed":
      if (!link.isClaimed) return undefined
      return { ...link, isClaimed: false, reorgEpoch: (link.reorgEpoch ?? 0) + 1 }
    case "refundSubmitted":
      if (link.isRefunded) return undefined
      return { ...link, refundTxHash: event.refundTxHash, refundKind: event.refundKind }
    case "refunded":
      if (link.isRefunded) return undefined
      return {
        ...link,
        isRefunded: true,
        ...(link.isClaimed ? { isClaimed: false } : {}),
        paylink: undefined,
        refundTxHash: event.refundTxHash ?? link.refundTxHash,
        refundKind: event.refundKind ?? link.refundKind,
      }
    case "refundDropped":
      if (link.isRefunded || link.refundTxHash !== event.refundTxHash) return undefined
      return { ...link, refundTxHash: undefined, refundKind: undefined }
    case "migrated":
      if (link.isClaimed || link.isRefunded) return undefined
      return { ...link, isMigrated: true }
  }
}
