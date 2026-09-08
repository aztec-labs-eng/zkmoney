import { Icon, Spinner, TopNavIconButton } from "@obsidion/web-ds"
import { useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { useAppNotifications, type AppNotificationEntry } from "@obsidion/front-core"
import { createExternalState } from "../lib/externalState"
import { webStorage } from "../platform/storage/WebStorageAdapter"
import { rowTimestamp } from "./format"
import { Modal } from "./Modal"
import { usePhoneLayout } from "./usePhoneLayout"

const panelOpen = createExternalState(false)

/**
 * Pop the panel from outside the shell. A flow that hands work off mid-flight (send, withdraw)
 * calls this as it closes, so the live row it just minted is the next thing the user sees.
 */
export function openNotificationsPanel(): void {
  panelOpen.set(true)
}

/** Panel visibility, shared so any flow can open what the bell owns. */
export function useNotificationsPanelOpen(): [boolean, (open: boolean) => void] {
  return [useSyncExternalStore(panelOpen.subscribe, panelOpen.get), panelOpen.set]
}

/** SF Symbol names the producers emit → web-ds glyphs. */
const ICON: Record<string, string> = {
  "arrow.down.left": "receive",
  "arrow.up.right": "send",
  "link": "link",
  "checkmark.circle": "check-circle",
  "checkmark.circle.fill": "check-circle",
  "exclamationmark.triangle": "alert-triangle",
  "exclamationmark.triangle.fill": "alert-triangle",
  "lock.shield": "lock-shield",
  "arrow.uturn.backward": "reply",
  "person.crop.circle.badge.plus": "user-follow",
  "envelope": "mail",
  "person.badge.plus": "user-follow",
  "person.badge.minus": "user-unfollow",
  "plus.circle": "plus",
  "minus.circle": "minus",
  "arrow.left.arrow.right": "payments-arrows",
  "signature": "pencil",
}

export interface NotificationRoute {
  to: string
  /** Router state the activity feed opens a detail modal from. */
  state?: Record<string, string>
}

/**
 * Where a row tap lands: a mutual add opens the contact, a pot or group its own surface, everything
 * else the matching activity detail.
 */
export function notificationRoute(entry: AppNotificationEntry): NotificationRoute | null {
  const t = entry.target as {
    type: string
    txHash?: string
    bridgeKind?: string
    sourceId?: string
    contactId?: string
    requestId?: string
    fragment?: string
    groupId?: string
  }
  if (t.type === "contact.added") {
    return t.contactId ? { to: `/contacts/${encodeURIComponent(t.contactId)}` } : null
  }
  if (t.type === "pot.invite") {
    return t.requestId ? { to: `/pots/invite#${t.requestId}` } : null
  }
  // A pot with no link yet is still a draft, so its activity opens the list it sits in.
  if (t.type === "pot.activity") {
    return { to: t.fragment ? `/pots/pot#${t.fragment}` : "/pots" }
  }
  if (t.type === "group.activity") {
    return t.groupId ? { to: `/groups#${t.groupId}` } : null
  }
  const notice = `${entry.title} — ${entry.description}`
  if (t.type === "bridge.txDetail" && t.sourceId) {
    return {
      to: "/activity",
      state:
        t.bridgeKind === "withdrawal"
          ? { openWithdrawalId: t.sourceId, notice }
          : { openDepositAddress: t.sourceId, notice },
    }
  }
  return t.txHash ? { to: "/activity", state: { openTxHash: t.txHash, notice } } : null
}

/**
 * Toast identity. A live row and its settled outcome are the same entry id, so the key carries the
 * state too — otherwise a row seen in flight would count as already toasted once it settles.
 */
export function toastKey(entry: AppNotificationEntry): string {
  return entry.pending ? `${entry.id}:pending` : entry.id
}

/**
 * Entries the bell should toast: unread, not yet shown, and settled. A live row is status rather
 * than news, and the flow that starts one pops the panel itself once the user has signed — a toast
 * would otherwise land over the passkey sheet, before they have committed to anything.
 */
export function freshToasts(
  entries: AppNotificationEntry[],
  seen: Set<string>,
): AppNotificationEntry[] {
  return entries.filter((e) => !e.read && !e.pending && !seen.has(toastKey(e)))
}

export function NotificationsPanel({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const { entries, unreadCount, dismiss, dismissAll } = useAppNotifications(webStorage)

  const open = (entry: AppNotificationEntry) => {
    // A live row is not the user's to clear — its producer retires it when the work settles.
    if (!entry.pending) void dismiss(entry.id)
    onClose()
    const route = notificationRoute(entry)
    if (route) navigate(route.to, route.state ? { state: route.state } : undefined)
  }

  const content = (
    <>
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
          {phone && <TopNavIconButton icon="x" ariaLabel="Close notifications" onClick={onClose} />}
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
            {/* Live rows have no dismiss: their producer retires them when the work settles. */}
            {!entry.pending && (
              <button
                type="button"
                aria-label="Dismiss"
                className="zkm-btn-reset ww-notifications__dismiss"
                onClick={() => void dismiss(entry.id)}
              >
                <Icon name="x" size={14} strokeWidth={2.5} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  )
  return phone ? (
    <Modal variant="bare" label="Notifications" className="ww-notifications" onClose={onClose}>
      {content}
    </Modal>
  ) : (
    <div className="ww-notifications" role="dialog" aria-label="Notifications">{content}</div>
  )
}
