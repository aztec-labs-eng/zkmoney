import type { QueryFactory } from "../runtime/query"

export interface SubscriptionRead {
  toString(): string
  read(): Promise<boolean>
}

export function createSubscriptionChecks(query: QueryFactory) {
  const landed = new Set<string>()
  return {
    held: query<[SubscriptionRead], boolean>("claimFpcSubscription", {
      load: (check) => (landed.has(String(check)) ? Promise.resolve(true) : check.read()),
      stale: 0,
      final: (held) => held,
    }),
    landed: (key: string) => void landed.add(key),
  }
}

export type SubscriptionChecks = ReturnType<typeof createSubscriptionChecks>
