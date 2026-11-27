import type { Query, QueryFactory } from "../runtime/query"

/** How often a short link that isn't on chain yet is looked up again. */
const SHORT_LINK_POLL_MS = 5_000

/**
 * The full fragment a short link's seed stands for, read through `find`. It reads undefined until
 * the link's announce tx lands, so an entry polls while subscribed, and a failed read tries again at
 * the next poll. A found fragment is final.
 */
export function shortLinkFragments(
  query: QueryFactory,
  find: (seed: Uint8Array, signal: AbortSignal) => Promise<string | undefined>,
): Query<[Uint8Array], string | undefined> {
  return query<[Uint8Array], string | undefined>("shortLinkFragment", {
    load: find,
    poll: SHORT_LINK_POLL_MS,
    final: (fragment) => fragment !== undefined,
  })
}
