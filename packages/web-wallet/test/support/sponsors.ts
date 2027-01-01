import { createPace } from "@obsidion/core/cadence"
import { memoryStore, pageSponsors, queries, createSubscriptionChecks } from "@obsidion/front-core"

/**
 * A session's sponsor parts over an auth that records no account, so every batch pays with its
 * own note, and over `chain`. One per suite keeps its subscription answers across cases.
 */
export const selfPayingSession = (chain?: unknown) => ({
  auth: { accountRecord: async () => undefined },
  page: { sponsors: pageSponsors(), chain },
  subscriptionChecks: createSubscriptionChecks(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    memoryStore(0).readonly,
  ),
})

/** A session's subscription checks whose PXE read answers `held` for every key. */
export function checksHolding(held: boolean) {
  const checks = createSubscriptionChecks(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    memoryStore(0).readonly,
  )
  return {
    ...checks,
    held: (check: { toString(): string }) =>
      checks.held({ toString: () => String(check), read: async () => held }),
  }
}
