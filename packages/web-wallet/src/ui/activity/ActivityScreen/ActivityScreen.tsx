import { useId, useMemo, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  activityCsv,
  activityCsvFileName,
  transferPages,
  bestEffort,
  savingsCsv,
  selectRequests,
  type ActivityCsvToken,
  type TransferPages,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  ActiveFilters,
  ActivityFeedSkeleton,
  CountBadge,
  EmptyState,
  EntryTiles,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  Popover,
  Section,
  SectionHeader,
  SheetDragHandle,
  RowGroup,
} from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { OldVersionWithdrawalsNotice } from "../OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice"
import { ActivityUnreadNotice } from "../ActivityUnreadNotice/ActivityUnreadNotice"
import { getOldVersionWithdrawalStore } from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { useSavingsAvailable } from "@obsidion/wallet-features/flows/savings/useSavings"
import { useInvestingAssets } from "@obsidion/wallet-features/flows/invest/useInvest"
import { investOpen } from "@obsidion/wallet-features/flows/invest/investView"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { PageEnd, pagedItems } from "../../parts/pagedRows/pagedRows"
import { mergedRows } from "@obsidion/front-core"
import { Modal } from "../../parts/Modal"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import {
  activeFilters,
  dayOf,
  NO_FILTERS,
  removeFilter,
  type ActiveFilter,
  type ActivityFilters as Filters,
} from "@obsidion/wallet-features/activity/activityFilters"
import {
  groupByDay,
  openingFilters,
  selectActivity,
} from "@obsidion/wallet-features/flows/activity/activityView"
import { ActivityFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces, useVaults } from "../../savings/vaultFaces"
import {
  ActivityFilters,
  dateLabel,
  filterWords,
  type FilterDraft,
} from "../ActivityFilters/ActivityFilters"
import { PAYLINKS_PATH } from "../../shell/navPaths"
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
import { withSplitEntries, type ListedItem } from "@obsidion/wallet-features/splits/splitFeed"
import { SplitRow } from "../../splits/SplitRow/SplitRow"
import entryTilesCopy from "@obsidion/wallet-features/activity/EntryTiles/EntryTiles.copy"
import copy from "@obsidion/wallet-features/activity/ActivityScreen/ActivityScreen.copy"
import styles from "./ActivityScreen.module.css"
import { isOutstandingLink } from "@obsidion/wallet-features/flows/paylink/unclaimedLink"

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

/** A day's label: Today, else its date, with the year once it is not this year's. */
function dayLabel(day: string, today: string): string {
  if (day === today) return copy.today
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    timeZone: "UTC",
  })
}

/**
 * Activity: the feed under date labels, the way to Requests, and filters. `?account=wallet` and
 * `?account=savings` open on an account, which its "View all" links to.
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
  const walletSession = useSession()
  const { transfers, reads, page: session } = walletSession
  const splits = useSplits(walletSession).records
  const page = useStore(pages.rows)
  const walletToken =
    useWalletToken() ??
    (import.meta.env.DEV && session.demo.active() ? DEMO_WALLET_TOKEN : undefined)
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const [params, setParams] = useSearchParams()
  const savingsShown = useSavingsAvailable(walletSession)
  const investShown = useStore(walletSession.investLine, (line) =>
    investOpen(session.config.invest, line),
  )
  const [filters, setFilters] = useState<Filters>(() => openingFilters(params))
  const assets = useInvestingAssets(walletSession)
  const [draft, setDraft] = useState<FilterDraft | null>(null)
  const panelId = useId()
  const titleId = useId()

  const now = useStore(session.wallClock)
  const today = dayOf(now)
  const vaults = useVaults()
  const vaultNames = useVaultFaces()
  const source = { vaults: vaultNames, config: session.config, ensNames: session.chain.ensName }
  const list = selectActivity(feed, pagedItems(feed.items, page), filters, now, assets)
  const onSavings = list.account === "savings"
  const hydrated = onSavings ? feed.savings.hydrated : feed.hydrated
  const assetsRead = list.account === "main" ? list.assets : undefined
  const shown = hydrated && !assetsRead
  const total = onSavings ? feed.savings.items.length : feed.items.length
  // Requests from contacts only: the count leaves out sent requests and the non-contact inbox.
  const open = selectRequests(feed).received.length
  const unclaimed = feed.items.filter(isOutstandingLink).length
  const applied = activeFilters(filters)
  // A move under the Savings filter reads as on the Wallet: unsigned, its direction in its line.
  // A split's unpaid shares list as one entry, which opens the split.
  const listed: readonly ListedItem[] = onSavings
    ? list.items
    : withSplitEntries(list.items, splits)
  const days = groupByDay<ListedItem>(listed).map(({ day, items }) => ({
    day,
    rows: items.map((item) =>
      item.kind === "split" ? (
        <SplitRow key={item.id} entry={item} />
      ) : (
        <ActivityFeedEntry key={item.id} item={item} source={source} />
      ),
    ),
  }))

  const apply = (next: Filters) => {
    setFilters(next)
    setDraft(null)
    if (params.has("account") || params.has("asset"))
      setParams(
        (current) => {
          current.delete("account")
          current.delete("asset")
          return current
        },
        { replace: true },
      )
  }

  const exportCsv = () => {
    if (!walletToken) return
    const name = activityCsvFileName(new Date(session.now()), onSavings ? "savings" : "main")
    if (onSavings) return downloadCsv(savingsCsv({ ...feed.savingsCsv, walletToken }), name)
    // Every row, read once for the file, and every transfer this device made.
    const csv = transfers.all().then((rows) =>
      activityCsv({
        ...feed.csv,
        transactions: [...rows, ...reads.transfers.get().records],
        walletToken,
        chainName,
        readsFills: readsBridgeFills(session.config),
      }),
    )
    void bestEffort(
      "unknown",
      csv.then((text) => downloadCsv(text, name)),
    )
  }

  const chipLabel = (active: ActiveFilter): string => {
    switch (active.kind) {
      case "account":
        return filterWords.account(active.value)
      case "vault":
        return vaultNames.get(active.value)?.name ?? active.value
      case "paylinks":
        return entryTilesCopy.paylinks.title
      case "asset":
        return session.config.investCopy[active.value]?.name ?? active.value
      case "type":
        return filterWords.type(active.value)
      case "status":
        return filterWords.status(active.value)
      case "date":
        return dateLabel(active.value)
    }
  }
  const chips = applied.map((active, index) => ({ value: String(index), label: chipLabel(active) }))

  const panel = draft && (
    <ActivityFilters
      draft={draft}
      onChange={setDraft}
      vaults={vaults}
      savings={savingsShown || filters.account === "savings"}
      investments={investShown || filters.account === "investments"}
      today={today}
      onApply={() => apply(draft.filters)}
      titleId={titleId}
    />
  )
  const filtersButton = (
    <PillButton
      label={copy.filters}
      icon="equalizer-line"
      size="control"
      count={applied.length || undefined}
      ariaLabel={applied.length ? fmt(copy.filtersApplied, { count: applied.length }) : undefined}
      ariaExpanded={!!draft}
      ariaControls={draft && !phone ? panelId : undefined}
      ariaHasPopup="dialog"
      onClick={() => setDraft(draft ? null : { filters })}
    />
  )

  return (
    <div className={styles.page} data-testid="activity">
      <PageHeader
        title={copy.title}
        trailing={
          <div className={styles.actions}>
            {hydrated && total > 0 && walletToken && (
              <PillButton
                label={copy.export}
                icon="download"
                size="control"
                iconOnly={phone}
                onClick={exportCsv}
              />
            )}
            {phone ? (
              filtersButton
            ) : (
              <Popover
                open={!!draft}
                onClose={() => setDraft(null)}
                content={panel}
                id={panelId}
                ariaLabelledBy={titleId}
              >
                {filtersButton}
              </Popover>
            )}
          </div>
        }
      />
      {phone && panel && (
        <Modal variant="bare" label={copy.filters} onClose={() => setDraft(null)}>
          <div className={styles.sheet}>
            <SheetDragHandle className={styles.handle} />
            {panel}
          </div>
        </Modal>
      )}
      <EntryTiles>
        <MenuList ariaLabel={entryTilesCopy.requests.title}>
          <MenuListRow
            icon="arrows-down-up"
            title={entryTilesCopy.requests.title}
            subtitle={entryTilesCopy.requests.subtitle}
            value={
              open > 0 ? (
                <CountBadge
                  count={open}
                  label={fmt(entryTilesCopy.requestsCount, { count: open })}
                />
              ) : undefined
            }
            onClick={() => navigate(REQUESTS_PATH)}
            testId="activity-requests"
            tight
            wrap
          />
        </MenuList>
        <MenuList ariaLabel={entryTilesCopy.paylinks.title}>
          <MenuListRow
            icon="link"
            title={entryTilesCopy.paylinks.title}
            subtitle={entryTilesCopy.paylinks.subtitle}
            value={
              unclaimed > 0 ? (
                <CountBadge
                  count={unclaimed}
                  label={fmt(entryTilesCopy.paylinksCount, { count: unclaimed })}
                />
              ) : undefined
            }
            onClick={() => navigate(PAYLINKS_PATH)}
            testId="activity-paylinks"
            tight
            wrap
          />
        </MenuList>
      </EntryTiles>
      {hydrated && feed.requestsUnavailable && <RequestsUnavailableNotice />}
      {!onSavings && hydrated && feed.oldVersionWithdrawalsUnread && (
        <OldVersionWithdrawalsNotice
          retry={() =>
            void bestEffort(
              "storage.unavailable",
              getOldVersionWithdrawalStore(session.platform.storage.account).load(),
            )
          }
        />
      )}
      {chips.length > 0 && (
        <ActiveFilters
          items={chips}
          onRemove={(index) => setFilters(removeFilter(filters, applied[Number(index)]))}
          removeLabel={(label) => fmt(copy.remove, { label })}
          clearLabel={copy.clearAll}
          onClear={() => setFilters(NO_FILTERS)}
          ariaLabel={copy.applied}
        />
      )}
      {(!hydrated || assetsRead === "pending") && <ActivityFeedSkeleton />}
      {hydrated && assetsRead === "failed" && (
        <ActivityUnreadNotice retry={session.chain.spotHoldings.refresh} />
      )}
      {shown &&
        days.map(({ day, rows }) => (
          <Section key={day}>
            <SectionHeader title={dayLabel(day, today)} tone="muted" as="h3" />
            <RowGroup>{rows}</RowGroup>
          </Section>
        ))}
      {/* Keyed by the page, so each page watches the end afresh. */}
      {!onSavings && shown && !page.complete && (
        <PageEnd key={page.records.length} onReach={pages.more} />
      )}
      {shown && list.items.length === 0 && (
        <EmptyState body={applied.length > 0 ? copy.noMatch : copy.empty} />
      )}
    </div>
  )
}
