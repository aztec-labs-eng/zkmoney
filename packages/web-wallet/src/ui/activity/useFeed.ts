import { useMemo } from "react"
import {
  balanceToMove,
  oneKeyToRead,
  selectFeed,
  UNREAD,
  type Feed,
  type ReadonlyStore,
  type RecordSet,
  type Registrations,
  type Transaction,
  rotationView,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { selectBackupShares } from "@obsidion/front-core"
import {
  useHoldingPrices,
  useSavingsTokens,
} from "@obsidion/wallet-features/flows/savings/useSavings"
import { useInvestTokens } from "@obsidion/wallet-features/flows/invest/useInvest"
import { useContactDirectory } from "../../session/contacts"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { useSession } from "../../session/session"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { feedRows } from "@obsidion/wallet-features/flows/feedSources"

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
  const unitsReadAt = useStore(session.investLine, (s) => s.unitsReadAt)
  const holdingPrices = useHoldingPrices(session)
  // Pending until the deployment's holdings are read.
  const savingsTokens = useSavingsTokens(session)
  const investTokens = useInvestTokens(session)
  // A deposit is placed once both are read: an investing asset's must never count as dollars.
  const savingsUnknown = savingsTokens === undefined || investTokens === undefined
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
  const activating = useNameClaimPending(session)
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
      balanceReadAt: { main: mainReadAt, holdings: sharesReadAt, invest: unitsReadAt },
      holdingPrices,
      savingsTokens,
      investTokens,
      savingsUnknown,
      oldVersions: { main: oldMain, savings: oldSavings },
      backupMove: { main: moveMain, shares: moveShares },
      previousAccount,
      activating,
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
    unitsReadAt,
    holdingPrices,
    savingsTokens,
    investTokens,
    savingsUnknown,
    oldMain,
    oldSavings,
    moveMain,
    moveShares,
    activeNetworkId,
    account,
    address,
    previousAccount,
    activating,
  ])
  const sources = useMemo(() => feedRows(session, rows, txHash), [session, rows, txHash])
  return { feed: useStore(sources, select), registrations: records, handle }
}
