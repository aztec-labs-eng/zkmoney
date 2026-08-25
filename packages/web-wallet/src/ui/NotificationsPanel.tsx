import { Icon, Spinner } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import { useAppNotifications, type AppNotificationEntry } from "@obsidion/front-core"
import { webStorage } from "../platform/storage/WebStorageAdapter"
import { rowTimestamp } from "./format"

/** SF Symbol names the producers emit → web-ds glyphs. */
const ICON: Record<string, string> = {
  "arrow.down.left": "receive",
  "arrow.up.right": "send",
  "checkmark.circle": "check-circle",
  "checkmark.circle.fill": "check-circle",
  "exclamationmark.triangle": "alert-triangle",
  "exclamationmark.triangle.fill": "alert-triangle",
  "lock.shield": "lock-shield",
  "arrow.uturn.backward": "reply",
}

/** Router state the activity feed opens a detail modal from. */
export function activityStateFor(entry: AppNotificationEntry): Record<string, string> | null {
  const t = entry.target as {
    type: string
    txHash?: string
    bridgeKind?: string
    sourceId?: string
  }
  const notice = `${entry.title} — ${entry.description}`
  if (t.type === "bridge.txDetail" && t.sourceId) {
    return t.bridgeKind === "withdrawal"
      ? { openWithdrawalId: t.sourceId, notice }
      : { openDepositAddress: t.sourceId, notice }
  }
  return t.txHash ? { openTxHash: t.txHash, notice } : null
}

export function NotificationsPanel({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const { entries, unreadCount, dismiss, dismissAll } = useAppNotifications(webStorage)

  const open = (entry: AppNotificationEntry) => {
    // A live row is not the user's to clear — its producer retires it when the work settles.
    if (!entry.pending) void dismiss(entry.id)
    onClose()
    const state = activityStateFor(entry)
    if (state) navigate("/activity", { state })
  }

  return (
    <div className="ww-notifications" role="dialog" aria-label="Notifications">
      <div className="ww-notifications__head">
        <span>Notifications</span>
        <span className="ww-notifications__head-actions">
          {unreadCount > 0 && <span className="ww-notifications__new">{unreadCount} new</span>}
          {entries.length > 0 && (
            <button
              type="button"
              className="zkm-btn-reset ww-notifications__clear"
              onClick={() => void dismissAll()}
            >
              Clear all
            </button>
          )}
        </span>
      </div>
      <div className="ww-notifications__list">
        {entries.length === 0 && <p className="ww-notifications__empty">No notifications yet</p>}
        {entries.map((entry) => (
          <div key={entry.id} className="ww-notifications__item">
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-notifications__row"
              onClick={() => open(entry)}
            >
              <div className="zkm-avatar__disc zkm-activity-row__glyph">
                <Icon name={ICON[entry.systemIcon] ?? "bell"} size={20} color="#fff" />
              </div>
              <span className="ww-notifications__body">
                <span className="ww-notifications__title">{entry.title}</span>
                <span className="ww-notifications__desc">{entry.description}</span>
              </span>
              <span className="ww-notifications__time">
                {entry.pending ? <Spinner size={14} /> : rowTimestamp(entry.timestampMs)}
              </span>
              {!entry.read && <span className="ww-notifications__dot" aria-label="Unread" />}
            </button>
            <button
              type="button"
              aria-label="Dismiss"
              className="zkm-btn-reset ww-notifications__dismiss"
              onClick={() => void dismiss(entry.id)}
            >
              <Icon name="x" size={14} strokeWidth={2.5} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
