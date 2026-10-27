import { useEffect, useState } from "react"
import { Icon } from "@obsidion/web-ds"
import { RecurringRequestModal } from "./RecurringRequestModal"
import { useRecurringRequests } from "./useRecurringRequests"
import { recurringSeriesView } from "./recurringView"

/**
 * Recurring requests in one direction, newest first, each opening its sheet. `openId` opens one on
 * arrival, such as from a notification.
 */
export function RecurringRequestsSection({
  direction,
  openId,
}: {
  direction: "outgoing" | "incoming"
  openId?: string
}) {
  const { series, periods } = useRecurringRequests()
  const [open, setOpen] = useState<string | undefined>(openId)
  useEffect(() => setOpen(openId), [openId])
  const mine = series
    .filter((s) => s.direction === direction)
    .sort((a, b) => b.createdAt - a.createdAt)
  const opened = series.find((s) => s.id.toLowerCase() === open?.toLowerCase())
  if (mine.length === 0 && !opened) return null
  return (
    <>
      <div className="ww-requests__recurring" aria-label="Recurring requests">
        {mine.map((s) => {
          const view = recurringSeriesView(s, periods)
          const due =
            direction === "incoming" && view.unpaidCount > 0 ? ` · ${view.unpaidCount} due` : ""
          return (
            <button
              key={s.id}
              type="button"
              className="zkm-btn-reset zkm-pressable ww-requests__code"
              onClick={() => setOpen(s.id)}
            >
              <Icon name="refresh" size={24} />
              <span className="ww-requests__code-text">
                <b>
                  @{view.contactTag} · {view.amountLabel} {view.cadence.toLowerCase()}
                </b>
                <span>
                  {view.statusLabel}
                  {view.nextDueLabel ? ` · next ${view.nextDueLabel}` : ""}
                  {due}
                </span>
              </span>
            </button>
          )
        })}
      </div>
      {opened && (
        <RecurringRequestModal
          series={opened}
          periods={periods}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  )
}
