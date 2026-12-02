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
  type TransferPages,
} from "@obsidion/front-core"
import { formatDateLabel, localDay } from "@obsidion/wallet-features/dateLabels"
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
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
import { withSplitEntries } from "@obsidion/wallet-features/splits/splitFeed"
import { SplitRow } from "../../splits/SplitRow/SplitRow"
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
 * `?account=savings` it is the Savings account's feed and export, as Savings' Home shows it.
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
  const session = useSession()
  const { transfers, reads, page: sessionPage } = session
  const splits = useSplits(session).records
  const today = useStore(sessionPage.wallClock, localDay)
  const page = useStore(pages.rows)
  const items = pagedItems(feed.items, page)
  const walletToken =
    useWalletToken() ?? (import.meta.env.DEV && demoMode.active() ? DEMO_WALLET_TOKEN : undefined)
  const navigate = useNavigate()
  const savings = useSearchParams()[0].get("account") === "savings"
  const [filter, setFilter] = useState<ActivityFilter>("All")
  const hydrated = savings ? feed.savings.hydrated : feed.hydrated
  const total = savings ? feed.savings.items.length : items.length
  const list: [string, ReactNode[]][] = savings
    ? groupByDay(selectActivity(feed.savings.items, filter), today).map(([label, items]) => [
        label,
        items.map((item) => <SavingsActivityRow key={item.id} item={item} />),
      ])
    : groupByDay(withSplitEntries(selectActivity(items, filter), splits), today).map(
        ([label, items]) => [
          label,
          items.map((item) => (
            <Fragment key={item.id}>
              {item.kind === "split" ? <SplitRow entry={item} /> : <ActivityRow item={item} />}
            </Fragment>
          )),
        ],
      )

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {savings ? copy.savingsTitle : copy.title}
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
        {!savings && hydrated && feed.requestsUnavailable && <RequestsUnavailableNotice />}
        {!savings && hydrated && feed.oldVersionWithdrawalsUnread && (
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
        {!savings && filter === "Pending" && (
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
        {!savings && hydrated && !page.complete && (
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
        {!savings && filter === "Pending" && (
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
              const name = activityCsvFileName(
                new Date(sessionPage.now()),
                savings ? "savings" : "main",
              )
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
