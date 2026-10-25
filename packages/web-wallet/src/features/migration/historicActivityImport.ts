/**
 * Once per page load and account: the activity this browser kept for the account on retired
 * rollups, carried into this rollup's stores. The account's own databases are read, so an account
 * switch during the read drops the import, and the next boot tries again; the writes hold the session
 * lock, so no switch lands between them.
 */
import {
  importHistoricActivity,
  SIPADepositStore,
  TransactionStorage,
  WithdrawalStorage,
  type HistoricActivityImported,
} from "@obsidion/front-core"
import { oncePerKey } from "../../lib/oncePerKey"
import { getActiveStorageId, withOwnedSession } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const imports = new Map<string, Promise<HistoricActivityImported | null>>()

export function importHistoricActivityOnce(): Promise<HistoricActivityImported | null> {
  const storageId = getActiveStorageId()
  if (!storageId) return Promise.resolve(null)
  return oncePerKey(imports, storageId, () =>
    importHistoricActivity({
      storage: webStorage,
      readOtherDatabases: (read) => webStorage.readOtherDatabases(read),
      transactions: TransactionStorage.get(webStorage),
      sipaDeposits: SIPADepositStore.get(webStorage),
      withdrawals: WithdrawalStorage.get(webStorage),
      holdSession: (writes) => withOwnedSession(storageId, writes),
    }),
  )
}
