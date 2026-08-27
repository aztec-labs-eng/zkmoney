/**
 * Shared plumbing for the pot and group producers. All three read a store snapshot on every change,
 * so the same two problems recur: a device that has just synced holds a backlog it must not shout
 * about one row at a time, and a re-ingest must not mint a second row for an event already told.
 *
 * The id-keyed `createIfAbsent` dedup handles the second. This handles the first: a run of same-kind
 * entries past `MAX_ROWS_PER_DRAIN` collapses into one summary, and what a summary stood in for is
 * remembered so the next genuinely new entry notifies on its own rather than re-forming the summary.
 */

import type { AppNotificationStore, CreateAppNotificationInput } from "./AppNotificationStore"

/**
 * How far back a snapshot is read. Longer than the transfer producers' 24h because an invite sits
 * unanswered for days and a cost is recorded against a trip, not a moment.
 */
export const POT_ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** Past this many same-kind entries in one pass, the pass summarises instead of listing. */
export const MAX_ROWS_PER_DRAIN = 3

/**
 * Mint one kind's entries, oldest first. `absorbed` is the producer's memory of what a summary
 * already stood for — entries in it are never minted individually afterwards.
 */
export async function mintBatch(
  store: AppNotificationStore,
  items: CreateAppNotificationInput[],
  absorbed: Set<string>,
  summarize: (items: CreateAppNotificationInput[]) => CreateAppNotificationInput,
): Promise<void> {
  const fresh = items.filter((item) => !absorbed.has(item.id))
  if (fresh.length === 0) return
  if (fresh.length <= MAX_ROWS_PER_DRAIN) {
    for (const item of fresh) await store.createIfAbsent(item)
    return
  }
  await store.createIfAbsent(summarize(fresh))
  for (const item of fresh) absorbed.add(item.id)
}

/** Group candidates into per-subject buckets, preserving insertion order within each. */
export function bucketBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const buckets = new Map<string, T[]>()
  for (const item of items) {
    const bucket = buckets.get(key(item))
    if (bucket) bucket.push(item)
    else buckets.set(key(item), [item])
  }
  return buckets
}
