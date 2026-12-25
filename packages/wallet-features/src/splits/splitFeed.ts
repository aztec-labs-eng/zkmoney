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
  /** A request link's split, which lists as a request link does. */
  request?: true
  /** Its shares, and how many of them are paid, once the split itself is read. */
  count?: number
  paidCount?: number
  /** Its cancel is publishing (`held`, dimmed), or just published (`now`, folding away). */
  going?: "held" | "now"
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

/** How long a split whose cancel was just published keeps its row: the 0.35s it takes to fold. */
export const SPLIT_FOLD_MS = 350

/** Which cancelled splits a view saw publishing, and when each one's publish was seen sent. */
export interface SplitCancelsSeen {
  /** The indexes of the splits whose cancel was seen running. */
  held: readonly number[]
  /** When each split's cancel was seen sent, by index. */
  folding: Readonly<Record<number, number>>
}

export const NO_SPLIT_CANCELS: SplitCancelsSeen = { held: [], folding: {} }

const sameSeen = (a: SplitCancelsSeen, b: SplitCancelsSeen) =>
  a.held.length === b.held.length &&
  a.held.every((index, i) => b.held[i] === index) &&
  Object.keys(a.folding).length === Object.keys(b.folding).length &&
  Object.entries(a.folding).every(([index, at]) => b.folding[Number(index)] === at)

/**
 * `listed` with each split being cancelled shown as its cancel goes: dimmed (`held`) while the
 * cancel's Operation runs here; once it is sent, folding (`now`) for `SPLIT_FOLD_MS` if a view saw
 * it run, then out of the list until its share requests close; as it was when the cancel failed.
 * `seen` is what the last call returned, the same object while nothing changed, and `now` the time.
 */
export function withCancellingSplits(
  listed: readonly ListedItem[],
  splits: readonly SplitRecord[],
  operations: readonly OperationRecord[],
  seen: SplitCancelsSeen,
  now: number,
): { listed: ListedItem[]; seen: SplitCancelsSeen } {
  const held: number[] = []
  const folding: Record<number, number> = {}
  const shown: ListedItem[] = []
  for (const item of listed) {
    const record = item.kind === "split" ? splits.find((r) => r.index === item.index) : undefined
    const op =
      record?.cancelled && record.operationId
        ? operations.find((r) => r.operationId === record.operationId)
        : undefined
    if (item.kind !== "split" || !record || !op || op.state === "failed") {
      shown.push(item)
    } else if (op.state === "local") {
      held.push(item.index)
      shown.push({ ...item, going: "held" })
    } else if (seen.held.includes(item.index) || seen.folding[item.index] !== undefined) {
      const at = seen.folding[item.index] ?? now
      if (now - at >= SPLIT_FOLD_MS) continue
      folding[item.index] = at
      shown.push({ ...item, going: "now" })
    }
  }
  const next = { held, folding }
  return { listed: shown, seen: sameSeen(seen, next) ? seen : next }
}
