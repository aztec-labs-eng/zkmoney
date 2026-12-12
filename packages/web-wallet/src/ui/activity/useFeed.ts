import { useMemo } from "react"
import {
  balanceToMove,
  derived,
  mergedRows,
  oneKeyToRead,
  selectFeed,
  UNREAD,
  type Feed,
  type FeedSources,
  type ReadonlyStore,
  type RecordSet,
  type Registrations,
  type Transaction,
  type Session,
  rotationView,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { selectBackupShares } from "@obsidion/front-core"
import {
  useHoldingPrices,
  useSavingsTokens,
} from "@obsidion/wallet-features/flows/savings/useSavings"
import { useContactDirectory } from "../../session/contacts"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { useSession } from "../../session/session"
import { feedSources } from "@obsidion/wallet-features/flows/feedSources"

/** The feed's records: the rows listed, Home's by default, joined by a deep-linked row's hash. */
export function feedRows(
  session: Session,
  rows?: ReadonlyStore<RecordSet<Transaction>>,
  txHash?: string,
): ReadonlyStore<FeedSources> {
  if (!txHash) return rows ? feedSources(session.feedBase, rows) : session.feed
  const listed = rows ?? session.homeRows
  const shown = mergedRows([listed, session.transfers.where("hash", txHash.toLowerCase())])
  // The listed rows alone say whether the list has loaded: an opened row's read never blanks it.
  return feedSources(
    session.feedBase,
    derived([shown, listed], (all, own) => ({ ...all, loaded: own.loaded, failed: own.failed })),
  )
}

/** The feed, from the stores and what the view knows beside them. */
export function useFeed({
  registration,
  chainTime,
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
  /** Reads chain time, which gates a creator paylink's recovery offer. */
  chainTime?: boolean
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
  const chainNow = usePolledChainSeconds(session, chainTime === true)
  const mainReadAt = useStore(useSession().balances.view, (v) => v.readAt)
  const mainToken = useStore(session.balances.view, (v) => v.token)
  const mainAnchor = useStore(session.balances.view, (v) => v.anchor)
  const lines = useStore(session.savingsLine, (s) => s.lines)
  const sharesReadAt = useStore(session.savingsLine, (s) => s.sharesReadAt)
  const holdingPrices = useHoldingPrices(session)
  // Pending until the deployment's holdings are read.
  const savingsTokens = useSavingsTokens(session)
  const savingsUnknown = savingsTokens === undefined
  const rotations = rotationView(session)
  const oneKeyAccount = useStore(rotations, (set) => oneKeyToRead(set.records, address))
  const oneKey = useStore(oneKeyAccount ? session.oneKeyBalances(oneKeyAccount) : UNREAD, (state) =>
    state.status === "ready" ? state.value : undefined,
  )
  const moveMain = useStore(rotations, (set) =>
    balanceToMove(set.records, address, mainToken, mainAnchor, oneKey),
  )
  const rotationRecords = useStore(rotations, (set) => set.records)
  const moveShares = useMemo(
    () => selectBackupShares(lines, rotationRecords, address, oneKey),
    [lines, rotationRecords, address, oneKey],
  )
  const { main: oldMain, savings: oldSavings } = useOldVersionHoldings(
    session,
    session.page.demo.active(),
  )
  const previousAccount = useStore(session.savedPreviousAccount.address)
  const activeNetworkId = useStore(session.page.networkId)
  const regSipa = registration?.sipaAddress
  const regTs = registration?.ts
  const select = useMemo(() => {
    const ctx = {
      contacts: { rows: contacts, hydrated, failed },
      registrations: { records, handle },
      registration: regSipa !== undefined ? { sipaAddress: regSipa, ts: regTs! } : undefined,
      chainNowSec: chainNow,
      activeNetworkId,
      account: account ?? address,
      balanceReadAt: { main: mainReadAt, holdings: sharesReadAt },
      holdingPrices,
      savingsTokens,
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
    sharesReadAt,
    holdingPrices,
    savingsTokens,
    savingsUnknown,
    oldMain,
    oldSavings,
    moveMain,
    moveShares,
    activeNetworkId,
    account,
    address,
    previousAccount,
  ])
  const sources = useMemo(() => feedRows(session, rows, txHash), [session, rows, txHash])
  return { feed: useStore(sources, select), registrations: records, handle }
}
