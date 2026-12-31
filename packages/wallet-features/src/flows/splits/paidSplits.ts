/** The splits everyone has paid, as the feed's history keeps them. */
import {
  splitWithRequestStates,
  type PaymentRequest,
  type SplitRecord,
} from "@obsidion/front-core/headless"
import type { ListedItem, SplitEntry } from "../../splits/splitFeed"

/**
 * When each split was last paid, by its index: when the last of its payments landed, or its payer
 * said they paid another way. A tagged share's deposit has no row in `items`, so its request dates it.
 */
function lastPaidAt(items: readonly ListedItem[], requests: readonly PaymentRequest[]) {
  const landed = new Map(
    items.flatMap((item) =>
      item.kind === "tx" && item.tx.txHash ? [[item.tx.txHash, item.ts] as const] : [],
    ),
  )
  const last = new Map<number, number>()
  const keepLatest = (index: number, at: number) =>
    last.set(index, Math.max(last.get(index) ?? 0, at))
  for (const { split, paidOutside, claimedPaid, paidByDeposit, fulfillmentTxHash } of requests) {
    const at = paidOutside
      ? claimedPaid?.at
      : paidByDeposit?.at ?? landed.get(fulfillmentTxHash ?? "")
    if (split && at !== undefined) keepLatest(split.index, at)
  }
  for (const item of items)
    if (item.kind === "paidLink" && item.request.split)
      keepLatest(item.request.split.index, item.ts)
  return last
}

/**
 * `items` with an entry for each split everyone has paid, newest first: it says what its payments
 * were for, and lists with the last of them. `requests` say a share is paid before the split's
 * record does.
 */
export function withPaidSplits(
  items: readonly ListedItem[],
  splits: readonly SplitRecord[],
  requests: readonly PaymentRequest[],
): ListedItem[] {
  const paidAt = lastPaidAt(items, requests)
  const paid = splits.flatMap((record): SplitEntry[] => {
    if (record.cancelled) return []
    const { shares } = splitWithRequestStates(record, record.index, requests) ?? record
    if (shares.some((s) => s.state === "owed")) return []
    return [
      {
        kind: "split",
        id: `split_${record.index}`,
        ts: paidAt.get(record.index) ?? record.createdAt,
        direction: "in",
        pending: false,
        index: record.index,
        note: record.note,
        amount: {
          atomic: shares.reduce((sum, s) => sum + s.amountAtomic, 0n),
          decimals: record.token.decimals,
        },
        count: shares.length,
        paidCount: shares.length,
      },
    ]
  })
  return [...paid, ...items].sort((a, b) => b.ts - a.ts)
}
