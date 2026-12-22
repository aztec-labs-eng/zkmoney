import type { Query, QueryFactory } from "../runtime/query"
import type { Needs, Ready } from "../runtime/runtime"

export const LINK_REREAD_MS = 5_000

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
