import type { Query, QueryFactory } from "../runtime/query"

/**
 * How long apart a link's status is read while its reader follows it: a fresh escrow's note becomes
 * readable only a few blocks after creation, since the PXE trails the tip.
 */
export const LINK_REREAD_MS = 5_000

/**
 * Each link's status, read through `read` with what the last read left, and read again every
 * {@link LINK_REREAD_MS} while subscribed. The reader that follows it ends its subscription once
 * nothing a read again would add, which ends the reads.
 */
export function linkStatuses<T>(
  query: QueryFactory,
  read: (fragment: string, held: T | undefined, signal: AbortSignal) => Promise<T>,
): Query<[fragment: string], T> {
  const status: Query<[fragment: string], T> = query("linkStatus", {
    load(fragment, signal) {
      const held = status(fragment).get()
      return read(fragment, held.status === "ready" ? held.value : undefined, signal)
    },
    poll: LINK_REREAD_MS,
  })
  return status
}
