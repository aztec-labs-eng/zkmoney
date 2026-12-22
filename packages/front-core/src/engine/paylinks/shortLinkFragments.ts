import type { Query, QueryFactory } from "../runtime/query"
import type { Needs, Ready } from "../runtime/runtime"

const SHORT_LINK_POLL_MS = 5_000

export function shortLinkFragments<N extends Needs>(
  query: QueryFactory,
  needs: N,
  find: (seed: Uint8Array, signal: AbortSignal, ready: Ready<N>) => Promise<string | undefined>,
): Query<[Uint8Array], string | undefined> {
  return query<[Uint8Array], string | undefined, N>("shortLinkFragment", {
    needs,
    load: find,
    poll: SHORT_LINK_POLL_MS,
    final: (fragment) => fragment !== undefined,
  })
}
