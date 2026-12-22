import type { FeedItem, Money, OperationRecord, SplitRecord } from "@obsidion/front-core/headless"

export interface SplitEntry {
  kind: "split"
  id: string
  ts: number
  direction: "in"
  pending: true
  index: number
  note: string
  amount: Money
  count?: number
  paidCount?: number
  going?: "held" | "now"
}

export type ListedItem = FeedItem | SplitEntry

const splitOf = (item: FeedItem) =>
  item.kind === "request" && item.request.direction === "outgoing" ? item.request.split : undefined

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

export const SPLIT_FOLD_MS = 350

export interface SplitCancelsSeen {
  held: readonly number[]
  folding: Readonly<Record<number, number>>
}

export const NO_SPLIT_CANCELS: SplitCancelsSeen = { held: [], folding: {} }

const sameSeen = (a: SplitCancelsSeen, b: SplitCancelsSeen) =>
  a.held.length === b.held.length &&
  a.held.every((index, i) => b.held[i] === index) &&
  Object.keys(a.folding).length === Object.keys(b.folding).length &&
  Object.entries(a.folding).every(([index, at]) => b.folding[Number(index)] === at)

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
