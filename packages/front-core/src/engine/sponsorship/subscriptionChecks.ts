import type { QueryFactory } from "../runtime/query"

/** One subscription read: it keys by its (account, ClaimFPC, rail), and `read` asks the PXE. */
export interface SubscriptionRead {
  toString(): string
  read(): Promise<boolean>
}

/**
 * Whether each (account, ClaimFPC, rail) holds its subscription. A held one stays known. A missing
 * one is read again next time, unless a subscribe of its key landed since.
 */
export function createSubscriptionChecks(query: QueryFactory) {
  const landed = new Set<string>()
  return {
    held: query<[SubscriptionRead], boolean>("claimFpcSubscription", {
      load: (check) => (landed.has(String(check)) ? Promise.resolve(true) : check.read()),
      stale: 0,
      final: (held) => held,
    }),
    /** A subscribe of `key` landed. */
    landed: (key: string) => void landed.add(key),
  }
}

/** The session's subscription checks, as `createSubscriptionChecks` builds them. */
export type SubscriptionChecks = ReturnType<typeof createSubscriptionChecks>
