/** The feed's lists with a split's unpaid share requests as one entry, which opens the split. */
import type { FeedItem, Money, OperationRecord, SplitRecord } from "@obsidion/front-core/headless"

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
  /** Its shares, and how many of them are paid, once the split itself is read. */
  count?: number
  paidCount?: number
  /** Its cancel is publishing (`held`, dimmed), or just published (`now`, folding away). */
  going?: "held" | "now"
}

export type ListedItem = FeedItem | SplitEntry

const splitOf = (item: FeedItem) =>
  item.kind === "request" && item.request.direction === "outgoing" ? item.request.split : undefined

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
      ...(record && { count: record.shares.length, paidCount: record.shares.length - 1 }),
    }
    entries.set(split.index, entry)
    listed.push(entry)
  }
  return listed
}

/** How long a split whose cancel was just published keeps its folding row. */
export const SPLIT_FOLD_MS = 1500

/** Which cancelled splits a view saw publishing, and when each one's publish was seen sent. */
export interface SplitCancelsSeen {
  /** The indexes of the splits whose cancel was seen running. */
  held: readonly number[]
  /** When each split's cancel was seen sent, by index. */
  folding: Readonly<Record<number, number>>
}

export const NO_SPLIT_CANCELS: SplitCancelsSeen = { held: [], folding: {} }

function cancelledEntry(record: SplitRecord, going: SplitEntry["going"]): SplitEntry {
  const owed = record.shares.filter((share) => share.state === "owed")
  return {
    kind: "split",
    id: `split_${record.index}`,
    ts: record.createdAt,
    direction: "in",
    pending: true,
    index: record.index,
    note: record.note,
    amount: {
      atomic: owed.reduce((sum, share) => sum + share.amountAtomic, 0n),
      decimals: record.token.decimals,
    },
    count: record.shares.length,
    paidCount: record.shares.length - owed.length,
    going,
  }
}

const sameSeen = (a: SplitCancelsSeen, b: SplitCancelsSeen) =>
  a.held.length === b.held.length &&
  a.held.every((index, i) => b.held[i] === index) &&
  Object.keys(a.folding).length === Object.keys(b.folding).length &&
  Object.entries(a.folding).every(([index, at]) => b.folding[Number(index)] === at)

/**
 * The rows Requests keeps for splits being cancelled, which their share requests no longer list:
 * dimmed while the cancel's Operation runs here, folding for `SPLIT_FOLD_MS` once a view that saw it
 * run sees it sent, and as it was when the cancel failed. `seen` is what the last call returned, the
 * same object while nothing changed, and `now` the time.
 */
export function selectCancellingSplits(
  splits: readonly SplitRecord[],
  operations: readonly OperationRecord[],
  seen: SplitCancelsSeen,
  now: number,
): { entries: SplitEntry[]; seen: SplitCancelsSeen } {
  const entries: SplitEntry[] = []
  const held: number[] = []
  const folding: Record<number, number> = {}
  for (const record of splits) {
    if (!record.cancelled || !record.operationId) continue
    const op = operations.find((r) => r.operationId === record.operationId)
    if (!op) continue
    if (op.state === "local") {
      held.push(record.index)
      entries.push(cancelledEntry(record, "held"))
    } else if (op.state === "failed") {
      entries.push(cancelledEntry(record, undefined))
    } else if (seen.held.includes(record.index) || seen.folding[record.index] !== undefined) {
      const at = seen.folding[record.index] ?? now
      if (now - at >= SPLIT_FOLD_MS) continue
      folding[record.index] = at
      entries.push(cancelledEntry(record, "now"))
    }
  }
  const next = { held, folding }
  return { entries, seen: sameSeen(seen, next) ? seen : next }
}
