import type { Query, QueryFactory } from "../runtime/query"
import type { Needs, Ready } from "../runtime/runtime"

/**
 * How long apart a link's status is read while its reader follows it: a fresh escrow's note becomes
 * readable only a few blocks after creation, since the PXE trails the tip.
 */
export const LINK_REREAD_MS = 5_000

/**
 * Each link's status, read through `read` with what the last read left once `needs` are ready, and
 * read again every {@link LINK_REREAD_MS} while subscribed. The reader that follows it ends its
 * subscription once nothing a read again would add, which ends the reads.
 */
export function linkStatuses<T, N extends Needs>(
  query: QueryFactory,
  needs: N,
  read: (fragment: string, held: T | undefined, signal: AbortSignal, ready: Ready<N>) => Promise<T>,
): Query<[fragment: string], T> {
  const status: Query<[fragment: string], T> = query<[fragment: string], T, N>("linkStatus", {
    needs,
    load(fragment, signal, ready) {
      const held = status(fragment).get()
      return read(fragment, held.status === "ready" ? held.value : undefined, signal, ready)
    },
    poll: LINK_REREAD_MS,
  })
  return status
}
