import { pageSponsors } from "../../src/features/registration/sponsorAccounts"

/**
 * A session's sponsor parts over an auth that records no account, so every batch pays with its
 * own note, and over `chain`. One per suite keeps its subscription answers across cases.
 */
export const selfPayingSession = (chain?: unknown) => ({
  page: { sponsors: pageSponsors({ accountRecord: async () => undefined } as never), chain },
  subscriptionChecks: new Map<string, Promise<boolean>>(),
})
