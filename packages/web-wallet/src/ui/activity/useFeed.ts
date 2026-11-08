import { useMemo } from "react"
import {
  balanceToMove,
  selectFeed,
  useSavingsPosition,
  useStore,
  type Feed,
  type FeedSources,
  type ReadonlyStore,
  type RecordSet,
  type Registrations,
  type Transaction,
  useResource,
} from "@obsidion/front-core"
import { rotationView } from "../../features/backupPasskey/backupRotations"
import { useContactDirectory } from "../../session/contacts"
import { useOldVersionHoldings } from "../../features/migration/oldVersionBalance"
import { usePolledChainSeconds } from "../../features/paylink/chainTime"
import { useSession, type Session } from "../../session/session"
import { feedSources, mergedRows } from "./feedSources"

/** The feed's records: the rows listed, Home's by default, joined by a deep-linked row's hash. */
export function feedRows(
  session: Session,
  rows?: ReadonlyStore<RecordSet<Transaction>>,
  txHash?: string,
): ReadonlyStore<FeedSources> {
  if (!txHash && !rows) return session.feed
  const listed = txHash
    ? mergedRows([rows ?? session.homeRows, session.transfers.query("hash", txHash.toLowerCase())])
    : rows!
  return feedSources(session.feedBase, listed)
}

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
  const { contacts, hydrated, failed } = useContactDirectory()
  const session = useSession()
  const records = useStore(session.registrations.view, (view) => view.records)
  const handle = useStore(session.identity, (identity) => identity.value?.handle)
  const address = useStore(session.identity, (identity) => identity.value?.address)
  const chainNow = usePolledChainSeconds(chainNode)
  const mainReadAt = useStore(useSession().balances.view, (v) => v.readAt)
  const mainToken = useStore(session.balances.view, (v) => v.token)
  const mainAnchor = useStore(session.balances.view, (v) => v.anchor)
  const position = useSavingsPosition().position
  // Pending until the session knows whether Savings has a row; null where it has none.
  const savings = useResource(session.savings)
  const savingsToken = savings?.assetAddress
  const savingsUnknown = savings === undefined
  const rotations = rotationView(session)
  const moveMain = useStore(rotations, (set) =>
    balanceToMove(set.records, address, mainToken, mainAnchor),
  )
  const moveShares = useStore(rotations, (set) =>
    balanceToMove(set.records, address, savings?.balance.tokenAddress, position?.sharesAnchor),
  )
  const { main: oldMain, savings: oldSavings } = useOldVersionHoldings()
  const previousAccount = useStore(session.savedPreviousAccount.address)
  // eslint-disable-next-line local/held-service -- ZKM-1852
  const activeNetworkId = useResource(useSession().wallet)?.networkId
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
      savingsToken,
      savingsUnknown,
      oldVersions: { main: oldMain, savings: oldSavings },
      backupMove: { main: moveMain, shares: moveShares },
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
    savingsToken,
    savingsUnknown,
    oldMain,
    oldSavings,
    moveMain,
    moveShares,
    activeNetworkId,
    account,
    previousAccount,
  ])
  const sources = useMemo(() => feedRows(session, rows, txHash), [session, rows, txHash])
  return { feed: useStore(sources, select), registrations: records, handle }
}
