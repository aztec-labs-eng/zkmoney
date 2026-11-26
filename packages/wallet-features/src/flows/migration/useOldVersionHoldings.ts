import { useMemo, useSyncExternalStore } from "react"
import {
  memoryStore,
  type BalanceEntry,
  type RecordSet,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { metadataRecordStates } from "@obsidion/front-core/headless"
import { oldVersionHoldings, oldVersionReads, savedOldSavingsSources } from "./oldVersionBalance"
import type { UpgradeLockPage } from "./upgradeLock"
import { useRecordState } from "./useRecordState"
import { useUpgradeLock } from "./useUpgradeLock"

const NO_BALANCES = memoryStore<RecordSet<BalanceEntry>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** What the signed-in account holds on old versions, and whether Home waits for it. */
export function useOldVersionHoldings(
  session: Pick<Session, "balanceStore" | "identity"> & {
    page: UpgradeLockPage
    metadataRecordState?: ReturnType<typeof metadataRecordStates> | null
  },
  demo: boolean,
): ReturnType<typeof oldVersionHoldings> {
  const { page } = session
  const { records, loaded, failed } = useStore(session.balanceStore?.view ?? NO_BALANCES)
  const changed = useSyncExternalStore(
    oldVersionReads.changes.subscribe,
    oldVersionReads.changes.get,
  )
  const free = useSyncExternalStore(
    oldVersionReads.released.subscribe,
    oldVersionReads.released.get,
  )
  const scanned = useSyncExternalStore(
    oldVersionReads.savingsSources.subscribe,
    oldVersionReads.savingsSources.get,
  )
  const saved = savedOldSavingsSources(page)
  const sources = useMemo(
    () => scanned ?? (saved === null ? undefined : new Set<string>(JSON.parse(saved))),
    [scanned, saved],
  )
  const account = useStore(session.identity, (s) => s.value?.address)
  const lock = useUpgradeLock(session, account, demo).state
  const record = useRecordState(session)
  return useMemo(
    () =>
      oldVersionHoldings(page, {
        records,
        loaded,
        failed,
        account,
        lock,
        record,
        free,
        sources,
        demo,
      }),
    // `changed` re-reads the marks.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1625
    [page, records, loaded, failed, account, free, changed, lock, record, sources, demo],
  )
}
