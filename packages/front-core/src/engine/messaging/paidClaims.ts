import { keyedService } from "../runtime/service"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

/** A payer's word that they paid request `requestId` by the requester's way `method`, last said at `at`. */
export type PaidClaim = { requestId: string; method: number; at: number }

/**
 * What a payer told requesters they paid another way, kept on this device so a reloaded link still
 * shows the claim and can send it again.
 */
export type PaidClaims = {
  get(requestId: string): Promise<PaidClaim | undefined>
  save(claim: PaidClaim): Promise<void>
}

/**
 * The page's paid claims in `db`. A payer may have no account, so every account on the device shares
 * them. The store opens on first use, since the page builds this before its database opens.
 */
export function createPaidClaims({ db }: { db: Database }): PaidClaims {
  const opened = keyedService("paidClaims", { retry: "manual" }, async () => {
    const store = persistentStore<PaidClaim>(db, {
      prefix: "claims/paid",
      version: 1,
      id: (claim) => claim.requestId,
      load: "all",
    })
    await store.ready
    return store
  })
  return {
    get: async (requestId) => (await opened().ready()).get(requestId),
    async save(claim) {
      const store = await opened().ready()
      await store.apply(claim.requestId, (current) => paidClaimTransition(current, claim))
    },
  }
}

/** A claim said again moves on; one from before the saved claim came from an older send. */
export function paidClaimTransition(
  current: PaidClaim | undefined,
  next: PaidClaim,
): PaidClaim | undefined {
  return current && next.at <= current.at ? undefined : next
}
