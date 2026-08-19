import { useEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Icon, TopNavIconButton } from "@obsidion/web-ds"
import { ActivityListSkeleton } from "../Skeletons"
import { groupByDay } from "./activityGroups"
import { useActivityEntries, type ActivityEntry } from "./useActivityEntries"

type Tab = "transactions" | "pending"

/** Rows revealed per scroll step — the list grows as the sentinel enters view. */
const PAGE_SIZE = 25

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="ww-activity-empty" data-testid="activity-empty">
      <Icon name="history-clock" size={28} color="var(--text-secondary)" />
      <span className="zkm-type-card-title" style={{ color: "var(--text-primary)" }}>
        {title}
      </span>
      <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
        {body}
      </span>
    </div>
  )
}

function GroupedList({ entries }: { entries: ActivityEntry[] }): ReactNode {
  return groupByDay(entries).map((group) => (
    <div key={group.label} className="ww-activity-group">
      <span className="ww-activity-group__label" data-testid="activity-date-header">
        {group.label}
      </span>
      {group.entries.map((entry) => entry.node)}
    </div>
  ))
}

/**
 * Activity: modal over Home with the Transactions / Pending tab pair. Transactions lists
 * terminal and in-progress items of every type; Pending lists only actionable cards and its
 * tab label carries the live count. Both group by date, newest first; the switcher stays
 * fixed while the list scrolls.
 */
export function ActivityScreen() {
  const navigate = useNavigate()
  const { entries, hydrated, loadFailed, retry, detailModals } = useActivityEntries()
  // Home's "View all" lands on the matching tab: ?tab=pending opens Pending, else Transactions.
  const [params] = useSearchParams()
  const [tab, setTab] = useState<Tab>(params.get("tab") === "pending" ? "pending" : "transactions")
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const pending = entries.filter((e) => e.actionable)
  const transactions = entries.filter((e) => !e.actionable)
  const list = tab === "pending" ? pending : transactions
  const shown = list.slice(0, visibleCount)
  const hasMore = list.length > visibleCount

  const close = () => navigate("/")

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") navigate("/")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [navigate])

  // Infinite scroll: reveal the next page when the sentinel scrolls into view.
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && setVisibleCount((count) => count + PAGE_SIZE),
      { rootMargin: "200px" },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, tab])

  const selectTab = (next: Tab) => {
    setTab(next)
    setVisibleCount(PAGE_SIZE)
  }

  return (
    <>
      <div className="ww-modal-overlay" onClick={close}>
        <div
          className="ww-modal ww-activity-modal"
          role="dialog"
          aria-label="Activity"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="ww-activity-modal__header">
            <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
              Activity
            </span>
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
          </div>

          <div className="ww-activity-tabs" role="tablist" aria-label="Activity tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "transactions"}
              className={`zkm-btn-reset zkm-pressable ww-activity-tab${
                tab === "transactions" ? " ww-activity-tab--active" : ""
              }`}
              data-testid="activity-tab-transactions"
              onClick={() => selectTab("transactions")}
            >
              Transactions
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "pending"}
              className={`zkm-btn-reset zkm-pressable ww-activity-tab${
                tab === "pending" ? " ww-activity-tab--active" : ""
              }`}
              data-testid="activity-tab-pending"
              onClick={() => selectTab("pending")}
            >
              {pending.length > 0 ? `Pending ${pending.length}` : "Pending"}
            </button>
          </div>

          <div className="ww-activity-list" data-testid="activity-list">
            {loadFailed && (
              <div className="ww-activity-error" role="alert">
                <span className="zkm-type-body-sm">Couldn't load your activity.</span>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-activity-error__retry"
                  onClick={retry}
                >
                  Retry
                </button>
              </div>
            )}
            {!hydrated && <ActivityListSkeleton rows={5} />}
            {hydrated && shown.length > 0 && <GroupedList entries={shown} />}
            {hydrated &&
              shown.length === 0 &&
              !loadFailed &&
              (tab === "pending" ? (
                <EmptyState
                  title="Nothing pending"
                  body="Requests and unclaimed links that need your attention will show up here."
                />
              ) : (
                <EmptyState
                  title="Nothing here yet"
                  body="Transactions will show up as soon as you make your first one."
                />
              ))}
            {hasMore && (
              <div ref={sentinelRef} className="ww-activity-more" aria-hidden>
                <ActivityListSkeleton rows={1} />
              </div>
            )}
          </div>
        </div>
      </div>
      {detailModals}
    </>
  )
}
