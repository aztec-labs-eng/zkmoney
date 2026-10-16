import { useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { activityCsv, activityCsvFileName, formatDateLabel, savingsCsv } from "@obsidion/front-core"
import { ActionMenu, ActivityRowVariantContext, GradientText } from "@obsidion/web-ds"
import { NonContactRequestsEntry } from "../../features/requests/IncomingRequestsScreen"
import { RequestsUnavailableNotice } from "../../features/requests/RequestsUnavailableNotice"
import { ActivityListSkeleton } from "../Skeletons"
import { PanelScrollArea } from "../PanelScrollArea"
import { PanelActionButton } from "../PanelActionButton"
import { useActivityEntries, type ActivityEntry } from "./useActivityEntries"
import emptyArt from "../../assets/contacts/empty-txns.webp"

const FILTERS = ["All", "Deposits", "Withdrawals", "Sent", "Received"] as const
type Filter = (typeof FILTERS)[number]
const EMPTY_LABEL: Record<Filter, string> = {
  All: "activity",
  Deposits: "deposits",
  Withdrawals: "withdrawals",
  Sent: "sent payments",
  Received: "received payments",
}

function matches(entry: ActivityEntry, filter: Filter): boolean {
  if (filter === "Deposits") return entry.category === "deposit"
  if (filter === "Withdrawals") return entry.category === "withdrawal"
  if (filter === "Sent" || filter === "Received") {
    return (
      entry.category === "payment" &&
      entry.direction === (filter === "Sent" ? "out" : "in") &&
      !entry.unpaidRequest
    )
  }
  return true
}

/** Newest-first entries bucketed under their day label (Today / Yesterday / date). */
function groupByDay(entries: ActivityEntry[]): [string, ActivityEntry[]][] {
  const groups = new Map<string, ActivityEntry[]>()
  for (const entry of entries) {
    const label = formatDateLabel(entry.ts)
    const group = groups.get(label)
    if (group) group.push(entry)
    else groups.set(label, [entry])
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

/**
 * Activity grouped by type and day, with a pending-only filter. With
 * `?account=savings` it is the Savings account's feed and export, as Savings' Home shows it.
 */
export function ActivityScreen() {
  const navigate = useNavigate()
  const activity = useActivityEntries()
  const savings = useSearchParams()[0].get("account") === "savings"
  const { requestsUnavailable, detailModals, csvSources, savingsCsvSources } = activity
  const entries = savings ? activity.savingsEntries : activity.entries
  const hydrated = savings ? activity.savingsHydrated : activity.hydrated
  const [filter, setFilter] = useState<Filter>("All")
  const [pendingOnly, setPendingOnly] = useState(false)
  const visible = entries.filter((e) => matches(e, filter) && (!pendingOnly || e.pending))
  const groups = groupByDay(visible)
  const options = (
    <div className="ww-activity__options">
      <ActionMenu
        label="Activity options"
        actions={[
          {
            title: pendingOnly ? "Show all" : "Show pending only",
            icon: "filter",
            onClick: () => setPendingOnly((pending) => !pending),
          },
          {
            title: "Export CSV",
            icon: "tray-deposit",
            separatorBefore: true,
            onClick: () =>
              downloadCsv(
                savings ? savingsCsv(savingsCsvSources) : activityCsv(csvSources),
                activityCsvFileName(new Date(), savings ? "savings" : "main"),
              ),
          },
        ]}
        renderTrigger={(props) => (
          <PanelActionButton {...props} label="Options" trailingIcon="chevron-down" />
        )}
      />
    </div>
  )
  const tabs = hydrated && entries.length > 0 && (
    <div
      className="ww-chip-row ww-activity__filters"
      style={{ marginBottom: 0 }}
      role="group"
      aria-label="Activity filter"
    >
      {FILTERS.map((f) => {
        const active = filter === f
        return (
          <button
            key={f}
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-type-button-secondary ww-activity__chip"
            data-active={active || undefined}
            aria-pressed={active}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        )
      })}
    </div>
  )

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText className="zkm-type-page-title">
          {savings ? "Savings activity" : "Activity"}
        </GradientText>
      </div>
      <PanelScrollArea fixedHeader={tabs} resetKey={`${filter}:${pendingOnly}`}>
        {!savings && hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
        {!hydrated && <ActivityListSkeleton rows={5} />}
        {hydrated && entries.length > 0 && (
          <ActivityRowVariantContext.Provider value="split">
            <div className="ww-activity__list">
              <div className="ww-contacts__section">
                <div className="ww-contacts__section-head">
                  {groups[0] && (
                    <span className="ww-contacts__label zkm-type-caption-med">{groups[0][0]}</span>
                  )}
                  {options}
                </div>
                {groups[0] && (
                  <div className="ww-activity__group">
                    {groups[0][1].map((entry) => entry.render())}
                  </div>
                )}
              </div>
              {groups.slice(1).map(([label, group]) => (
                <div key={label} className="ww-contacts__section">
                  <div className="ww-contacts__section-head">
                    <span className="ww-contacts__label zkm-type-caption-med">{label}</span>
                  </div>
                  <div className="ww-activity__group">{group.map((entry) => entry.render())}</div>
                </div>
              ))}
              {visible.length === 0 && (
                <div className="ww-empty">
                  <span className="zkm-type-body">
                    No {pendingOnly ? "pending " : ""}
                    {EMPTY_LABEL[filter]}
                    {pendingOnly ? "." : " yet."}
                  </span>
                </div>
              )}
            </div>
          </ActivityRowVariantContext.Provider>
        )}
        {hydrated && entries.length === 0 && (
          <div className="ww-empty">
            <img src={emptyArt} alt="" width={118} height={121} />
            <GradientText className="zkm-type-empty-title">No activity yet</GradientText>
            <span className="zkm-type-body">Make a deposit or paylink request.</span>
            <PanelActionButton
              icon="coins"
              label="Make Deposit"
              onClick={() => navigate("/deposit")}
            />
          </div>
        )}
        {!savings && filter === "All" && pendingOnly && (
          <NonContactRequestsEntry className="ww-activity__requests-entry" />
        )}
      </PanelScrollArea>
      {detailModals}
    </div>
  )
}
