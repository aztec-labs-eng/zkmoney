import { Fragment, useMemo, useState, type ReactNode } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  activityCsv,
  activityCsvFileName,
  transferPages,
  bestEffort,
  mergedRows,
  savingsCsv,
  selectActivity,
  type ActivityCsvToken,
  type ActivityFilter,
  type FeedItem,
  type TransferPages,
} from "@obsidion/front-core"
import { formatDateLabel, localDay } from "@obsidion/wallet-features/dateLabels"
import verifiedCopy from "@obsidion/wallet-features/verified/verified.copy"
import { selectActivityAccount } from "@obsidion/wallet-features/verified/walletAccount"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { useDemoMode } from "../../../dev/demoFlag"
import { GradientText, Icon } from "@obsidion/web-ds"
import { NonContactRequestsEntry } from "../../requests/NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { OldVersionWithdrawalsNotice } from "../OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice"
import { getOldVersionWithdrawalStore } from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { fmt } from "../../../lib/fmt"
import { ActivityDetailHost, useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { ActivityRow, SavingsActivityRow } from "../ActivityRow/ActivityRow"
import { PageEnd, pagedItems } from "../../parts/pagedRows/pagedRows"
import { ActivityListSkeleton } from "../../parts/Skeletons"
import copy from "./ActivityScreen.copy"
import styles from "./ActivityScreen.module.css"

const FILTERS = ["All", "Sent", "Received", "Pending"] as const satisfies readonly ActivityFilter[]

/** Newest-first items bucketed under their day label (Today / Yesterday / date). */
function groupByDay<T extends { ts: number }>(items: readonly T[], now: number): [string, T[]][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const label = formatDateLabel(item.ts, now)
    groups.set(label, [...(groups.get(label) ?? []), item])
  }
  return [...groups]
}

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
 * Activity panel: the unified feed with direction/pending filter chips, grouped by day. With
 * `?account=savings` or `?account=verified` it is that account's feed and export, as its Home
 * shows it.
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
  const demoMode = useDemoMode()
  const { feed, chainName } = useActivityHost()
  const { transfers, reads, page: sessionPage } = useSession()
  const today = useStore(sessionPage.wallClock, localDay)
  const page = useStore(pages.rows)
  const items = pagedItems(feed.items, page)
  const walletToken =
    useWalletToken() ?? (import.meta.env.DEV && demoMode.active() ? DEMO_WALLET_TOKEN : undefined)
  const navigate = useNavigate()
  const account = selectActivityAccount(useSearchParams()[0].get("account"))
  const savings = account === "savings"
  const verified = account === "verified"
  const main = account === "main"
  const [filter, setFilter] = useState<ActivityFilter>("All")
  const hydrated = savings
    ? feed.savings.hydrated
    : verified
    ? feed.verified.hydrated
    : feed.hydrated
  const total = savings
    ? feed.savings.items.length
    : verified
    ? feed.verified.items.length
    : items.length
  const feedRows = (rows: readonly FeedItem[]) =>
    groupByDay(selectActivity(rows, filter), today).map(([label, items]): [string, ReactNode[]] => [
      label,
      items.map((item) => (
        <Fragment key={item.id}>
          <ActivityRow item={item} />
        </Fragment>
      )),
    ])
  const list: [string, ReactNode[]][] = savings
    ? groupByDay(selectActivity(feed.savings.items, filter), today).map(([label, items]) => [
        label,
        items.map((item) => <SavingsActivityRow key={item.id} item={item} />),
      ])
    : feedRows(verified ? feed.verified.items : items)

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {savings ? copy.savingsTitle : verified ? verifiedCopy.activityTitle : copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className="ww-chip-row" style={{ marginBottom: 0 }}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="zkm-btn-reset zkm-pressable ww-activity__chip"
              data-active={filter === f || undefined}
              onClick={() => setFilter(f)}
            >
              {copy.filters[f]}
            </button>
          ))}
        </div>
        {main && hydrated && feed.requestsUnavailable && <RequestsUnavailableNotice />}
        {main && hydrated && feed.oldVersionWithdrawalsUnread && (
          <OldVersionWithdrawalsNotice
            retry={() =>
              void bestEffort(
                "storage.unavailable",
                getOldVersionWithdrawalStore(sessionPage.platform.storage.account).load(),
              )
            }
          />
        )}
        {/* Pending lists the requests: the ones from outside the contacts collapse into their inbox. */}
        {main && filter === "Pending" && (
          <NonContactRequestsEntry className={styles.activityRequestsEntry} />
        )}
        {!hydrated && <ActivityListSkeleton rows={5} />}
        {hydrated && list.length > 0 && (
          <div className={styles.activityList}>
            {list.map(([label, rows]) => (
              <div key={label} className="ww-contacts__section">
                <span className="ww-contacts__label">{label}</span>
                <div className={styles.activityGroup}>{rows}</div>
              </div>
            ))}
          </div>
        )}
        {/* Keyed by the page, so each page watches the end afresh. */}
        {main && hydrated && !page.complete && (
          <PageEnd key={page.records.length} onReach={pages.more} />
        )}
        {hydrated && list.length === 0 && (
          <div className="ww-empty">
            <span>
              {total === 0
                ? copy.empty
                : fmt(copy.emptyFilter, { filter: copy.filters[filter].toLowerCase() })}
            </span>
          </div>
        )}
        {main && filter === "Pending" && (
          <button
            type="button"
            className={`zkm-btn-reset ${styles.activityContacts}`}
            onClick={() => navigate("/contacts")}
          >
            {copy.seeContacts}
          </button>
        )}
      </div>
      {hydrated && total > 0 && walletToken && (
        <div className={styles.activityFoot}>
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${styles.activityExport}`}
            onClick={() => {
              const name = activityCsvFileName(new Date(sessionPage.now()), account)
              if (savings) return downloadCsv(savingsCsv({ ...feed.savingsCsv, walletToken }), name)
              // Every row, read once for the file, and every transfer this device made. The
              // Verified account's export holds its deposits alone.
              const sources = verified
                ? Promise.resolve(feed.verifiedCsv)
                : transfers.all().then((rows) => ({
                    ...feed.csv,
                    transactions: [...rows, ...reads.transfers.get().records],
                  }))
              const csv = sources.then((source) =>
                activityCsv({
                  ...source,
                  walletToken,
                  chainName,
                  readsFills: readsBridgeFills(sessionPage.config),
                }),
              )
              void bestEffort(
                "unknown",
                csv.then((text) => downloadCsv(text, name)),
              )
            }}
          >
            {copy.export}
            <Icon name="tray-deposit" size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
