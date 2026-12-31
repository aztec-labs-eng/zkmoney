import type { QueryFactory } from "../runtime/query"

/** One subscription read: it keys by its (account, ClaimFPC, rail), and `read` asks the PXE. */
export interface SubscriptionRead {
  toString(): string
  read(): Promise<boolean>
}

/**
 * Whether each (account, ClaimFPC, rail) holds its subscription. A held one stays known until a
 * reorg may have taken it. A missing one is read again next time, unless a subscribe of its key
 * landed since.
 */
export function createSubscriptionChecks(query: QueryFactory) {
  const known = new Set<string>()
  return {
    held: query<[SubscriptionRead], boolean>("claimFpcSubscription", {
      async load(check) {
        const key = String(check)
        if (known.has(key)) return true
        const held = await check.read()
        if (held) known.add(key)
        return held
      },
      stale: 0,
    }),
    /** A subscribe of `key` landed. */
    landed: (key: string) => void known.add(key),
    /** The chain dropped a tx that may have subscribed: every key is read again. */
    forget: () => known.clear(),
  }
}

/** The session's subscription checks, as `createSubscriptionChecks` builds them. */
export type SubscriptionChecks = ReturnType<typeof createSubscriptionChecks>
