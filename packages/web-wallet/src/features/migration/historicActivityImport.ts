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
import { getActiveStorageId, withSessionLock } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const imports = new Map<string, Promise<HistoricActivityImported | null>>()

export function importHistoricActivityOnce(): Promise<HistoricActivityImported | null> {
  const storageId = getActiveStorageId()
  if (!storageId) return Promise.resolve(null)
  let run = imports.get(storageId)
  if (!run) {
    run = importHistoricActivity({
      storage: webStorage,
      readOtherDatabases: (read) => webStorage.readOtherDatabases(read),
      transactions: TransactionStorage.get(webStorage),
      sipaDeposits: SIPADepositStore.get(webStorage),
      withdrawals: WithdrawalStorage.get(webStorage),
      ownsStorage: () => getActiveStorageId() === storageId,
      holdSession: withSessionLock,
    })
    imports.set(storageId, run)
    run.catch(() => {
      if (imports.get(storageId) === run) imports.delete(storageId)
    })
  }
  return run
}
