import { Icon, Toast } from "@obsidion/web-ds"
import { useCallback, useEffect, useRef, useState } from "react"
import { AppNotificationStore, type AppNotificationEntry } from "@obsidion/front-core"
import { webStorage } from "../platform/storage/WebStorageAdapter"
import { useOperationsInProgress, useTabBoundOperation } from "../features/operations/operations"
import type { TabPlace } from "../features/operations/TabLine"
import {
  NotificationsPanel,
  freshToasts,
  toastKey,
  useNotificationList,
  useNotificationsPanelOpen,
  useRouteOpener,
  type EntryOpener,
  type NotificationScope,
} from "./NotificationsPanel"
import { PhoneIcon } from "./PhoneIcon"
import { usePhoneLayout } from "./usePhoneLayout"

/**
 * The bell while the wallet starts: nothing is listed yet. A tap opens the panel, which shows once
 * the wallet is up.
 */
export function IdleBell() {
  const [open, setOpen] = useNotificationsPanelOpen()
  return (
    <div className="ww-notifications__anchor">
      <BellButton
        label="Notifications"
        expanded={open}
        unread={false}
        onClick={() => setOpen(!open)}
      />
    </div>
  )
}

function BellButton({
  label,
  expanded,
  ring,
  unread,
  onClick,
}: {
  label: string
  expanded: boolean
  ring?: "is-tab-bound" | "is-safe"
  unread: boolean
  onClick: () => void
}) {
  const phone = usePhoneLayout()
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-iconbtn ww-iconbtn--lg"
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {ring && <span className={`ww-notifications__bell-ring ${ring}`} />}
      {phone ? <PhoneIcon name="bell" color="#fff" /> : <Icon name="bell" size={24} />}
      {unread && <span className="ww-notifications__bell-dot" />}
    </button>
  )
}

const store = () => AppNotificationStore.get(webStorage)

/**
 * Toast keys the wallet's bell has listed, per store. Shared by every unscoped toast surface, so one
 * mounted after another toasts what arrived while none was on screen, and nothing twice.
 */
const listedByStore = new WeakMap<object, { keys: Set<string> | null }>()

/**
 * Entries minted after hydration, queued to pop one at a time; the stored backlog stays behind the
 * bell. An id leaves the queue once its toast has shown. Only listed keys are remembered, so an
 * entry removed and minted again under its id toasts again.
 */
function useToastQueue(
  entries: AppNotificationEntry[],
  hydrated: boolean,
  open: boolean,
  shared: object | undefined,
) {
  const own = useRef<{ keys: Set<string> | null }>({ keys: null })
  let memory = own.current
  if (shared) {
    memory = listedByStore.get(shared) ?? { keys: null }
    listedByStore.set(shared, memory)
  }
  const [queue, setQueue] = useState<AppNotificationEntry[]>([])
  const toast = queue[0] ?? null
  useEffect(() => {
    if (!hydrated) return
    const fresh = memory.keys ? freshToasts(entries, memory.keys) : []
    memory.keys = new Set(entries.map(toastKey))
    if (fresh.length) setQueue((q) => [...q, ...fresh])
  }, [entries, hydrated, memory])
  const dropToast = useCallback(() => setQueue((q) => q.slice(1)), [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(dropToast, 8000)
    return () => clearTimeout(t)
  }, [toast, dropToast])
  // Opening the panel shows the same entries; a toast for a dismissed entry has nothing to open.
  useEffect(() => {
    if (open) setQueue([])
  }, [open])
  useEffect(() => {
    if (toast && !entries.some((e) => e.id === toast.id)) dropToast()
  }, [entries, toast, dropToast])
  return { toast, dropToast }
}

function EntryToast({
  entry,
  canOpen,
  onOpen,
  onDismiss,
  floating,
}: {
  entry: AppNotificationEntry
  canOpen: boolean
  onOpen: () => void
  onDismiss: () => void
  floating?: boolean
}) {
  return (
    <Toast
      className={`ww-notifications__toast${floating ? " ww-notifications__toast--floating" : ""}`}
      kind={entry.severity === "error" ? "error" : "success"}
      message={`${entry.title}: ${entry.description}`}
      actionLabel={canOpen ? "Open" : undefined}
      onAction={onOpen}
      onDismiss={onDismiss}
    />
  )
}

/** The bell's toasts without the bell, for a phone page whose own header has none. */
export function NotificationToasts() {
  const opener = useRouteOpener()
  const { entries, hydrated, opened } = useNotificationList()
  const { toast, dropToast } = useToastQueue(entries, hydrated, false, store())
  if (!toast) return null
  return (
    <EntryToast
      floating
      entry={toast}
      canOpen={!!opener(toast)}
      onOpen={() => {
        opened(toast)
        dropToast()
        opener(toast)?.()
      }}
      onDismiss={dropToast}
    />
  )
}

/** Bell + dropdown. Closing by any route marks everything read. */
export function NotificationsBell({
  openEntry,
  place = "tab",
  scope,
}: {
  openEntry?: EntryOpener
  place?: TabPlace
  scope?: NotificationScope
}) {
  const byRoute = useRouteOpener()
  const opener = openEntry ?? byRoute
  const [open, setOpen] = useNotificationsPanelOpen()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { entries, hydrated, unreadCount, opened, markAllRead } = useNotificationList(scope)
  const inScope = (op: { operationId: string } | undefined) =>
    !!op && (!scope || scope.operation(op.operationId))
  // Every unfinished operation, including a sent one this page no longer runs.
  const running = useOperationsInProgress().some(inScope)
  const tabBound = inScope(useTabBoundOperation())
  // A live notification (a registration sweeping, a deposit in flight) spins the bell too, so its
  // progress reads off the icon the same way a running operation does.
  const hasPending = entries.some((e) => e.pending)
  const spinning = running || hasPending
  const wasOpen = useRef(open)
  useEffect(() => {
    if (wasOpen.current && !open) void markAllRead()
    wasOpen.current = open
  }, [open, markAllRead])
  const close = useCallback(() => setOpen(false), [setOpen])

  const { toast, dropToast } = useToastQueue(entries, hydrated, open, scope ? undefined : store())
  const openToast = () => {
    if (!toast) return
    opened(toast)
    dropToast()
    opener(toast)?.()
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!anchorRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close()
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open, close])

  return (
    <div className="ww-notifications__anchor" ref={anchorRef}>
      <BellButton
        label={
          spinning
            ? running
              ? `Notifications, ${
                  tabBound ? `keep this ${place} open` : "a transaction is finishing"
                }`
              : "Notifications, something is in progress"
            : "Notifications"
        }
        expanded={open}
        ring={spinning ? (tabBound ? "is-tab-bound" : "is-safe") : undefined}
        unread={unreadCount > 0}
        onClick={() => (open ? close() : setOpen(true))}
      />
      {open && (
        <NotificationsPanel onClose={close} openEntry={opener} place={place} scope={scope} />
      )}
      {toast && !open && (
        <EntryToast
          entry={toast}
          canOpen={!!opener(toast)}
          onOpen={openToast}
          onDismiss={dropToast}
        />
      )}
    </div>
  )
}
