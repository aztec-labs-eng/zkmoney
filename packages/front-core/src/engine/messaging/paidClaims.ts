import { keyedService } from "../runtime/service"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

export type PaidClaim = { requestId: string; method: number; at: number }

export type PaidClaims = {
  get(requestId: string): Promise<PaidClaim | undefined>
  save(claim: PaidClaim): Promise<void>
}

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

export function paidClaimTransition(
  current: PaidClaim | undefined,
  next: PaidClaim,
): PaidClaim | undefined {
  return current && next.at <= current.at ? undefined : next
}
