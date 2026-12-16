/** The feed's lists with a split's unpaid share requests as one entry, which opens the split. */
import type { FeedItem, Money, SplitRecord } from "@obsidion/front-core/headless"

export interface SplitEntry {
  kind: "split"
  id: string
  /** When the split was made: where its first share would list. */
  ts: number
  direction: "in"
  pending: true
  index: number
  note: string
  /** What its unpaid shares add up to. */
  amount: Money
  /** A request link's split, which lists as a request link does. */
  request?: true
  /** Its shares, and how many of them are paid, once the split itself is read. */
  count?: number
  paidCount?: number
}

export type ListedItem = FeedItem | SplitEntry

const splitOf = (item: FeedItem) =>
  item.kind === "request" && item.request.direction === "outgoing" ? item.request.split : undefined

/** A request link's split: one open share, and no part of the requester's own. */
const isRequest = ({ shares, mineAtomic }: SplitRecord) =>
  shares.length === 1 && "open" in shares[0]!.payer && mineAtomic === 0n

/** `items` with each split's share requests folded into one entry where its first one lists. */
export function withSplitEntries(
  items: readonly FeedItem[],
  splits: readonly SplitRecord[],
): ListedItem[] {
  const entries = new Map<number, SplitEntry>()
  const listed: ListedItem[] = []
  for (const item of items) {
    const split = splitOf(item)
    if (!split || item.kind !== "request") {
      listed.push(item)
      continue
    }
    const held = entries.get(split.index)
    if (held) {
      held.amount = { ...held.amount, atomic: held.amount.atomic + item.amount.atomic }
      if (held.count !== undefined) held.paidCount = held.paidCount! - 1
      continue
    }
    const record = splits.find((r) => r.index === split.index)
    const entry: SplitEntry = {
      kind: "split",
      id: `split_${split.index}`,
      ts: item.ts,
      direction: "in",
      pending: true,
      index: split.index,
      note: item.request.note ?? "",
      amount: item.amount,
      ...(record && isRequest(record) && { request: true }),
      ...(record && { count: record.shares.length, paidCount: record.shares.length - 1 }),
    }
    entries.set(split.index, entry)
    listed.push(entry)
  }
  return listed
}
