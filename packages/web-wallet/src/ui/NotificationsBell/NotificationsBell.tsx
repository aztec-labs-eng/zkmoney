import { Toast, TopNavIconButton } from "@obsidion/web-ds"
import { useCallback, useEffect, useRef, useState } from "react"
import { fmt } from "../../lib/fmt"
import {
  useOperationsInProgress,
  useTabBoundOperation,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import type { TabPlace } from "../../features/operations/TabLine"
import {
  NotificationsPanel,
  nextToasts,
  useNotificationList,
  useNotificationsPanelOpen,
  useRouteOpener,
  type EntryOpener,
  type NotificationScope,
  type Toasts,
} from "../NotificationsPanel/NotificationsPanel"
import copy from "../notifications.copy"
import { notificationText } from "../notificationText"
// eslint-disable-next-line local/ui-session -- ZKM-1668
import { useSession, useOpenSession } from "../../session/session"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { PhoneIcon } from "../PhoneIcon"
import { usePhoneLayout } from "../usePhoneLayout"
import { useDomLayoutEffect } from "../useDomEffect"
import styles from "./NotificationsBell.module.css"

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
  return (
    <TopNavIconButton
      variant="outline"
      icon="notification-2-line"
      ariaLabel={label}
      expanded={expanded}
      onClick={onClick}
      overlay={ring && <span className={`ww-notifications__bell-ring ${ring}`} />}
      badge={unread && <span className={styles.notificationsBellDot} />}
    />
  )
}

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
  const bridge = acrossBridge(useSession().page.config)
  const [open, setOpen] = useNotificationsPanelOpen()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { entries, state, hydrated, unreadCount, opened, markAllRead } = useNotificationList(scope)
  const inScope = (op: { operationId: string } | undefined) =>
    !!op && (!scope || scope.operation(op.operationId))
  // Every unfinished operation, including a sent one this page no longer runs.
  const running = useOperationsInProgress(useOpenSession()).some(inScope)
  const tabBound = inScope(useTabBoundOperation(useOpenSession()))
  // A live notification (a registration sweeping, a deposit in flight) spins the bell too, so its
  // progress reads off the icon the same way a running operation does.
  const hasPending = entries.some((e) => e.pending)
  const spinning = running || hasPending
  const wasOpen = useRef(open)
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (wasOpen.current && !open) markAllRead()
    wasOpen.current = open
  }, [open, markAllRead])
  const close = useCallback(() => setOpen(false), [setOpen])

  // Entries first seen after this bell mounted pop a toast, one at a time; the backlog, all the list
  // holds once it is first complete (`hydrated`), stays behind the bell. An id leaves the queue once
  // its toast has shown.
  const [since] = useState(Date.now)
  const [toasts, setToasts] = useState<Toasts>({ seen: null, backlog: new Map(), queue: [], open })
  const next = nextToasts(toasts, { entries, state, hydrated, open, since })
  if (next !== toasts) setToasts(next)
  const toast = next.queue[0] ?? null
  const dropToast = useCallback(() => setToasts((t) => ({ ...t, queue: t.queue.slice(1) })), [])
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (!toast) return
    // eslint-disable-next-line local/timer-in-view -- ZKM-1945
    const t = setTimeout(dropToast, 8000)
    return () => clearTimeout(t)
  }, [toast, dropToast])
  const openToast = () => {
    if (!toast) return
    opened(toast)
    dropToast()
    opener(toast)?.()
  }

  // The popover hangs from the bell's right edge but keeps between the page's content edge and the top
  // bar's last control, so it never runs under the side rail: narrowed to fit, then shifted right.
  useDomLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!anchor || !(open || toast)) return
    const fit = () => {
      const pop = anchor.querySelector<HTMLElement>(
        ":scope > .ww-notifications, :scope > .ww-notifications__toast",
      )
      const bar = anchor.closest<HTMLElement>(".zkm-top-bar, .ww-topbar, .ww-invite__topbar")
      if (!pop || !bar) return
      const box = bar.getBoundingClientRect()
      const page = anchor.closest<HTMLElement>(".ww-content")
      const left = page
        ? page.getBoundingClientRect().left + parseFloat(getComputedStyle(page).paddingLeft)
        : box.left
      const right = box.right - parseFloat(getComputedStyle(bar).paddingRight)
      anchor.style.setProperty("--ww-notifications-room", `${right - left}px`)
      const edge = anchor.getBoundingClientRect().right
      anchor.style.setProperty(
        "--ww-notifications-shift",
        `${Math.max(0, left - (edge - pop.offsetWidth))}px`,
      )
    }
    fit()
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [open, toast])

  // eslint-disable-next-line local/effect-hook -- ZKM-1945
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
    <div className={styles.notificationsAnchor} ref={anchorRef}>
      <BellButton
        label={
          spinning
            ? running
              ? tabBound
                ? fmt(copy.bell.keepOpen, { place })
                : copy.bell.finishing
              : copy.bell.inProgress
            : copy.bell.label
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
        <Toast
          className="ww-notifications__toast"
          kind={toast.severity === "error" ? "error" : "success"}
          message={fmt(copy.panel.toast, notificationText(toast, bridge))}
          actionLabel={opener(toast) ? copy.panel.open : undefined}
          onAction={openToast}
          onDismiss={dropToast}
        />
      )}
    </div>
  )
}
