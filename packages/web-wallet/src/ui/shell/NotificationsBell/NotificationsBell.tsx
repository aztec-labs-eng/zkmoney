import { Icon, Toast } from "@obsidion/web-ds"
import { useCallback, useRef, useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { fmt } from "../../../lib/fmt"
import {
  useOperationsInProgress,
  useTabBoundOperation,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import type { TabPlace } from "../../operations/TabLine"
import {
  openBellFlow,
  type NotificationScope,
} from "@obsidion/wallet-features/flows/notifications/bellFlow"
import {
  NotificationsPanel,
  useNotificationList,
  useNotificationsPanelOpen,
  useRouteOpener,
  type EntryOpener,
} from "../NotificationsPanel/NotificationsPanel"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"
import { notificationText } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { useOpenSession, useSession, useSessionKey } from "../../../session/session"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { SharePaySheet } from "../../splits/SharePaySheet/SharePaySheet"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { PhoneIcon } from "../../parts/PhoneIcon"
import { useDomEffect } from "../../parts/useDomEffect"
import { Opened, useScreenFlow } from "../../parts/useScreenFlow"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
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
      {phone ? <PhoneIcon name="bell" color="var(--ink)" /> : <Icon name="bell" size={24} />}
      {unread && <span className={styles.notificationsBellDot} />}
    </button>
  )
}

interface NotificationsBellProps {
  openEntry?: EntryOpener
  place?: TabPlace
  scope?: NotificationScope
}

/**
 * The bell over the current Session. A page stays mounted through a switch of Session, the
 * visitor's to the account's or a replacement in the same namespace, so each switch builds the
 * bell again over the new one.
 */
export function NotificationsBell(props: NotificationsBellProps) {
  const sessionKey = useSessionKey()
  return <SessionBell key={sessionKey} {...props} />
}

/** The bell over the Session it mounts in, which its flow keeps. */
function SessionBell({ openEntry, place = "tab", scope }: NotificationsBellProps) {
  const byRoute = useRouteOpener()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  /** The split share whose pay sheet is open over the page. */
  const [share, setShare] = useState<string>()
  // A split share opens its pay sheet here, through the send's guard while it is owed.
  const opener: EntryOpener = (entry) => {
    const { about } = entry
    if (about.kind !== "splitShare") return (openEntry ?? byRoute)(entry)
    const { id, status } = about.request
    return () => (status === "pending" ? guard("send", () => setShare(id)) : setShare(id))
  }
  const bridge = acrossBridge(session.page.config)
  const [open, setOpen] = useNotificationsPanelOpen()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { entries, unreadCount } = useNotificationList(scope)
  const flow = useScreenFlow({ scope }, (latest) =>
    openBellFlow({ session, open: session.page.notificationsOpen, clock: session.page }, latest),
  )
  const inScope = (op: { operationId: string } | undefined) =>
    !!op && (!scope || scope.operation(op.operationId))
  // Every unfinished operation, including a sent one this page no longer runs.
  const running = useOperationsInProgress(useOpenSession()).some(inScope)
  const tabBound = inScope(useTabBoundOperation(useOpenSession()))
  // A live notification (a registration sweeping, a deposit in flight) spins the bell too, so its
  // progress reads off the icon the same way a running operation does.
  const hasPending = entries.some((e) => e.pending)
  const spinning = running || hasPending
  const close = useCallback(() => setOpen(false), [setOpen])

  const toast = useStore(flow.state, (t) => t.queue[0] ?? null)
  const openToast = () => {
    if (!toast) return
    flow.opened(toast)
    flow.dropToast()
    opener(toast)?.()
  }

  useDomEffect(() => {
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
      <Opened key={scope?.key} fire={flow.relist} />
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
        <NotificationsPanel
          flow={flow}
          onClose={close}
          openEntry={opener}
          place={place}
          scope={scope}
        />
      )}
      {toast && !open && (
        <Toast
          className="ww-notifications__toast"
          kind={toast.severity === "error" ? "error" : "success"}
          message={fmt(copy.panel.toast, notificationText(toast, bridge))}
          actionLabel={opener(toast) ? copy.panel.open : undefined}
          onAction={openToast}
          onDismiss={flow.dropToast}
        />
      )}
      {share && <SharePaySheet requestId={share} onClose={() => setShare(undefined)} />}
    </div>
  )
}
