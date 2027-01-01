import type { QueryFactory } from "../runtime/query"
import type { ReadonlyStore } from "../store/store"

/** One subscription read: it keys by its (account, ClaimFPC, rail), and `read` asks the PXE. */
export interface SubscriptionRead {
  toString(): string
  read(): Promise<boolean>
}

/**
 * Whether each (account, ClaimFPC, rail) holds its subscription. A held one stays known until the
 * chain loses a transaction, which may have subscribed: `offChain` counts those. A missing one is
 * read again next time, unless a subscribe of its key landed since.
 */
export function createSubscriptionChecks(query: QueryFactory, offChain: ReadonlyStore<number>) {
  /** `offChain` when each held key was learned. */
  const known = new Map<string, number>()
  return {
    held: query<[SubscriptionRead], boolean>("claimFpcSubscription", {
      async load(check) {
        const key = String(check)
        const at = offChain.get()
        if (known.get(key) === at) return true
        const held = await check.read()
        if (held) known.set(key, at)
        return held
      },
      stale: 0,
    }),
    /** A subscribe of `key` landed. */
    landed: (key: string) => void known.set(key, offChain.get()),
  }
}

/** The session's subscription checks, as `createSubscriptionChecks` builds them. */
export type SubscriptionChecks = ReturnType<typeof createSubscriptionChecks>
