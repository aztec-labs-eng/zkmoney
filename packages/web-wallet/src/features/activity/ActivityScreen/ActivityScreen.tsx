import { useMemo, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  activityCsv,
  activityCsvFileName,
  transferPages,
  bestEffort,
  savingsCsv,
  type ActivityCsvToken,
  type TransferPages,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { FilterChips, PageHeader, PillButton } from "@obsidion/web-ds"
import { useSession } from "../../../session/session"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { NonContactRequestsEntry } from "../../requests/NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { useSavingsAvailable } from "@obsidion/wallet-features/flows/savings/useSavings"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow, SavingsActivityRow } from "../../../ui/activity/ActivityRow/ActivityRow"
import { PageEnd, pagedItems } from "../../../ui/activity/pagedRows/pagedRows"
import { mergedRows } from "@obsidion/front-core"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import { selectActivityList, type ActivityChip } from "../activityView"
import copy from "./ActivityScreen.copy"
import styles from "./ActivityScreen.module.css"

type MainChip = Exclude<ActivityChip, "savings">

function downloadCsv(csv: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  link.click()
  URL.revokeObjectURL(url)
}

/** Demo mode boots no token service; its fixtures are in the wallet token. */
const DEMO_WALLET_TOKEN: ActivityCsvToken = {
  symbol: WALLET_TOKEN_SYMBOL,
  decimals: DEFAULT_DECIMALS,
}

/** The Main token the exports report in, once its metadata is read; under the wallet token's symbol. */
function useWalletToken(): ActivityCsvToken | undefined {
  const decimals = useStore(useSession().mainToken)?.decimals
  return decimals === undefined ? undefined : { symbol: WALLET_TOKEN_SYMBOL, decimals }
}

/**
 * Activity: the feed under All, Wallet, Savings and Requests chips. `?account=savings` selects
 * Savings, which Savings' "View all" opens.
 */
export function ActivityScreen() {
  const { transfers, reads } = useSession()
  const pages = useMemo(() => transferPages(transfers), [transfers])
  // A paid link's row dates it, wherever the row sits.
  const rows = useMemo(
    () => mergedRows([pages.rows, reads.paying, reads.transfers]),
    [pages, reads],
  )
  return (
    <ActivityDetailHost rows={rows}>
      <Activity pages={pages} />
    </ActivityDetailHost>
  )
}

function Activity({ pages }: { pages: TransferPages }) {
  const { feed, chainName } = useActivityHost()
  const session = useSession()
  const { transfers, reads, page: sessionPage } = session
  const page = useStore(pages.rows)
  const walletToken =
    useWalletToken() ??
    (import.meta.env.DEV && session.page.demo.active() ? DEMO_WALLET_TOKEN : undefined)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const savingsShown = useSavingsAvailable(session)
  const [mainChip, setMainChip] = useState<MainChip>("all")
  const chip: ActivityChip = params.get("account") === "savings" ? "savings" : mainChip
  const list = selectActivityList(feed, pagedItems(feed.items, page), chip)
  const savings = list.account === "savings"
  const hydrated = savings ? feed.savings.hydrated : feed.hydrated
  const total = savings ? feed.savings.items.length : feed.items.length
  const paged = chip === "all" || chip === "wallet"
  const requests = chip === "requests"

  const choose = (next: ActivityChip) => {
    if (next !== "savings") setMainChip(next)
    setParams(
      (current) => {
        if (next === "savings") current.set("account", "savings")
        else current.delete("account")
        return current
      },
      { replace: true },
    )
  }

  const exportCsv = () => {
    if (!walletToken) return
    const name = activityCsvFileName(new Date(), savings ? "savings" : "main")
    if (savings) return downloadCsv(savingsCsv({ ...feed.savingsCsv, walletToken }), name)
    // Every row, read once for the file, and every transfer this device made.
    const csv = transfers.all().then((rows) =>
      activityCsv({
        ...feed.csv,
        transactions: [...rows, ...reads.transfers.get().records],
        walletToken,
        chainName,
        readsFills: readsBridgeFills(sessionPage.config),
      }),
    )
    void bestEffort(
      "unknown",
      csv.then((text) => downloadCsv(text, name)),
    )
  }

  const chips = (["all", "wallet", "savings", "requests"] as const)
    .filter((value) => value !== "savings" || savingsShown || chip === "savings")
    .map((value) => ({ value, label: copy.chips[value] }))

  return (
    <div className={styles.page} data-testid="activity">
      <PageHeader
        title={copy.title}
        trailing={
          hydrated && total > 0 && walletToken ? (
            <PillButton label={copy.export} icon="download" onClick={exportCsv} />
          ) : undefined
        }
      />
      <FilterChips options={chips} value={chip} onChange={choose} ariaLabel={copy.filterLabel} />
      {(chip === "all" || requests) && hydrated && feed.requestsUnavailable && (
        <RequestsUnavailableNotice />
      )}
      {/* Requests from outside the contacts collapse into their inbox. */}
      {requests && <NonContactRequestsEntry className={styles.requestsEntry} />}
      {!hydrated && <ActivityListSkeleton rows={5} />}
      {hydrated && list.items.length > 0 && (
        <div className={styles.list}>
          {list.account === "savings"
            ? list.items.map((item) => <SavingsActivityRow key={item.id} item={item} />)
            : list.items.map((item) => <ActivityRow key={item.id} item={item} />)}
        </div>
      )}
      {/* Keyed by the page, so each page watches the end afresh. */}
      {paged && hydrated && !page.complete && (
        <PageEnd key={page.records.length} onReach={pages.more} />
      )}
      {hydrated && list.items.length === 0 && (
        <div className="ww-empty">
          <span>{copy.empty[chip]}</span>
        </div>
      )}
      {requests && (
        <button
          type="button"
          className={`zkm-btn-reset ${styles.contacts}`}
          onClick={() => navigate("/contacts")}
        >
          {copy.seeContacts}
        </button>
      )}
    </div>
  )
}
