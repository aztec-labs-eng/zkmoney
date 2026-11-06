import type { Database } from "./database"
import { persistentStore, type RecordSet } from "./persistentStore"
import { memoryStore, type ReadonlyStore } from "./store"

/** The balance card's "Not now": the threshold it was showing for. */
export interface BackupNudgePutOff {
  id: typeof CURRENT
  /** Main's balance threshold, atomic. */
  threshold: bigint
}

/** When the account's nudges to add a backup passkey were put off. */
export interface BackupNudges {
  /** The saved "Not now". A failed read is never none. */
  readonly putOff: ReadonlyStore<RecordSet<BackupNudgePutOff>>
  /** The one-device card was put off on this page; it returns in the next session. */
  readonly hiddenForPage: ReadonlyStore<boolean>
  /** Keeps the balance card hidden until Main's balance reaches a threshold above `threshold`. */
  putOffUntilAbove(threshold: bigint): Promise<void>
  hideForPage(): void
}

const CURRENT = "current"

export function createBackupNudges({ db }: { db: Database }): BackupNudges {
  const store = persistentStore<BackupNudgePutOff>(db, {
    prefix: "acct/backupNudges",
    version: 1,
    id: (record) => record.id,
    load: "all",
  })
  const hidden = memoryStore(false)
  return {
    putOff: store.view,
    hiddenForPage: hidden.readonly,
    putOffUntilAbove: (threshold) => store.put({ id: CURRENT, threshold }),
    hideForPage: () => hidden.set(true),
  }
}
