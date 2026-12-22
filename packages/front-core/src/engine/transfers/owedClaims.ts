import { migrateOwedClaims } from "../../storageMigrations/owedClaims"
import type { Database } from "../store/database"
import { loadRecords, persistentStore } from "../store/persistentStore"

export interface OwedClaim {
  paylinkId: string
  paylink_ph: string
  flavor: string
  amount_bucket: string
  at: number
}

export const OWED_CLAIM_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export interface OwedClaims {
  owe(claim: OwedClaim): Promise<void>
  settle(mined: (paylinkId: string) => boolean, now: number): Promise<OwedClaim[]>
}

export function createOwedClaims({ db }: { db: Database }): OwedClaims {
  const prefix = "acct/owedClaims"
  const store = persistentStore<OwedClaim>(db, {
    prefix,
    version: 1,
    id: (claim) => claim.paylinkId,
    migrate: (from, w) => migrateOwedClaims(from, w, prefix),
    load: "all",
  })
  return {
    owe: (claim) => store.put(claim),
    async settle(mined, now) {
      const owed = await loadRecords(store.view)
      if (owed.length === 0) return []
      return db.write(async (w) => {
        const sent: OwedClaim[] = []
        for (const { paylinkId } of owed) {
          const claim = await store.get(paylinkId, w)
          if (!claim) continue
          if (mined(paylinkId)) sent.push(claim)
          else if (now - claim.at <= OWED_CLAIM_MAX_AGE_MS) continue
          await store.remove(paylinkId, w)
        }
        return sent
      })
    },
  }
}
