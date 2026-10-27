import { useMemo, useSyncExternalStore } from "react"
import {
  derived,
  getActiveNetworkId,
  mergeRecords,
  selectFeed,
  useAssetContext,
  useContactsDirectory,
  useSavingsPosition,
  useStore,
  type Feed,
  type ReadonlyStore,
  type RecordSet,
  type Registrations,
  type Transaction,
} from "@obsidion/front-core"
import { getPreviousAccountWatcher } from "../../features/backupPasskey/previousAccountWatcher"
import { useOldVersionHoldings } from "../../features/migration/oldVersionBalance"
import { usePolledChainSeconds } from "../../features/paylink/chainTime"
import { useSession } from "../../platform/session"
import { feedSources } from "./feedSources"

/** The feed, from the stores and what the view knows beside them. */
export function useFeed({
  registration,
  chainNode,
  account,
  rows,
  txHash,
}: {
  /** The activity rows it lists; Home's newest rows by default. */
  rows?: ReadonlyStore<RecordSet<Transaction>>
  /** A row a deep link opens, read by its hash wherever it sits. */
  txHash?: string
  /** The pending registration's own row, while it has one. */
  registration?: { sipaAddress: string; ts: number }
  /** The node to read chain time from, which gates a creator paylink's recovery offer. */
  chainNode?: Parameters<typeof usePolledChainSeconds>[0]
  /** The session's account, which alone can take back the links it made. */
  account?: string
} = {}): {
  feed: Feed
  registrations: Registrations["records"]
  handle?: string
} {
  const { contacts, hydrated, failed } = useContactsDirectory()
  const session = useSession()
  const records = useStore(session.registrations)
  const handle = useStore(session.identity, (identity) => identity.value?.handle)
  const chainNow = usePolledChainSeconds(chainNode)
  const mainReadAt = useStore(useAssetContext().balances.view, (v) => v.readAt)
  const position = useSavingsPosition().position
  const { main: oldMain, savings: oldSavings } = useOldVersionHoldings()
  const watcher = getPreviousAccountWatcher()
  const previousAccount = useSyncExternalStore(
    watcher.subscribe,
    () => watcher.getSnapshot().address,
  )
  const activeNetworkId = getActiveNetworkId()
  const regSipa = registration?.sipaAddress
  const regTs = registration?.ts
  const select = useMemo(() => {
    const ctx = {
      contacts: { rows: contacts, hydrated, failed },
      registrations: { records, handle },
      registration: regSipa !== undefined ? { sipaAddress: regSipa, ts: regTs! } : undefined,
      chainNowSec: chainNow,
      activeNetworkId,
      account,
      balanceReadAt: { main: mainReadAt, savings: position?.sharesReadAt },
      sharePrice: position?.sharePrice,
      oldVersions: { main: oldMain, savings: oldSavings },
      previousAccount,
    }
    return (sources: Parameters<typeof selectFeed>[0]) => selectFeed(sources, ctx)
  }, [
    contacts,
    hydrated,
    failed,
    records,
    handle,
    regSipa,
    regTs,
    chainNow,
    mainReadAt,
    position,
    oldMain,
    oldSavings,
    activeNetworkId,
    account,
    previousAccount,
  ])
  const { activity, feedBase } = session
  const sources = useMemo(() => {
    const listed = rows ?? activity.view
    if (!txHash) return rows ? feedSources(feedBase, listed) : session.feed
    const routed = activity.query("hash", txHash.toLowerCase())
    const merged = derived([listed, routed] as const, (a, b) => mergeRecords([a, b], (r) => r.id))
    return feedSources(feedBase, merged)
  }, [session, activity, feedBase, rows, txHash])
  return { feed: useStore(sources, select), registrations: records, handle }
}
