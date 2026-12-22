import { Toast, TopNavIconButton } from "@obsidion/web-ds"
import { useCallback, useRef, useState } from "react"
import { UNREAD } from "@obsidion/front-core"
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
import {
  notificationText,
  toastLine,
} from "@obsidion/wallet-features/flows/notifications/notificationText"
import { useOpenSession, useSession, useSessionKey } from "../../../session/session"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { SharePaySheet, useAddMoneyFor } from "../../splits/SharePaySheet/SharePaySheet"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { useDomEffect, useDomLayoutEffect } from "../../parts/useDomEffect"
import { Opened, useScreenFlow } from "../../parts/useScreenFlow"
import { useAttention } from "../../parts/AttentionProvider/AttentionProvider"
import { useClaimSources } from "@obsidion/wallet-features/flows/notifications/useClaimSources"
import { useAssetUnits } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { useContactDirectory } from "../../../session/contacts"
import styles from "./NotificationsBell.module.css"

function BellButton({
  label,
  expanded,
  unread,
  onClick,
}: {
  label: string
  expanded: boolean
  unread: boolean
  onClick: () => void
}) {
  return (
    <TopNavIconButton
      variant="outline"
      icon="bell"
      ariaLabel={label}
      expanded={expanded}
      onClick={onClick}
      badge={unread && <span className={styles.notificationsBellDot} />}
    />
  )
}

interface NotificationsBellProps {
  openEntry?: EntryOpener
  place?: TabPlace
  scope?: NotificationScope
}

export function NotificationsBell(props: NotificationsBellProps) {
  const sessionKey = useSessionKey()
  return <SessionBell key={sessionKey} {...props} />
}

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
  const [share, setShare] = useState<string>()
  const addMoneyFor = useAddMoneyFor<string>(setShare)
  const opener: EntryOpener = (entry) => {
    const { about } = entry
    if (about.kind !== "incomingRequest") return (openEntry ?? byRoute)(entry)
    const { id, status } = about.request
    return () => (status === "pending" ? guard("send", () => setShare(id)) : setShare(id))
  }
  const bridge = acrossBridge(session.page.config)
  const claims = useClaimSources(session, useContactDirectory().contacts)
  const units = useAssetUnits(session)
  const [open, setOpen] = useNotificationsPanelOpen()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { entries, unreadCount } = useNotificationList(scope)
  const { sheetOpen, noticeShown } = useAttention()
  const held = sheetOpen || noticeShown
  const flow = useScreenFlow({ scope, held }, (latest) =>
    openBellFlow({ session, open: session.page.notificationsOpen, clock: session.page }, latest),
  )
  const inScope = (op: { operationId: string } | undefined) =>
    !!op && (!scope || scope.operation(op.operationId))
  const running = useOperationsInProgress(useOpenSession()).some(inScope)
  const tabBound = inScope(useTabBoundOperation(useOpenSession()))
  const hasPending = entries.some((e) => e.pending)
  const spinning = running || hasPending
  const close = useCallback(() => setOpen(false), [setOpen])

  const toast = useStore(flow.state, (t) => (t.held ? null : t.queue[0] ?? null))
  const grid = useStore(toast?.about.kind === "bridgeLive" ? session.page.slotGrid : UNREAD)
  const now = useStore(session.page.wallClock)
  const openToast = () => {
    if (!toast) return
    flow.opened(toast)
    flow.dropToast()
    opener(toast)?.()
  }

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
      <Opened key={`${scope?.key ?? ""}:${held}`} fire={flow.relist} />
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
        unread={unreadCount > 0}
        onClick={() => (open ? close() : setOpen(true))}
      />
      {open && <NotificationsPanel flow={flow} onClose={close} openEntry={opener} scope={scope} />}
      {toast && !open && (
        <Toast
          className="ww-notifications__toast"
          kind={toast.severity === "error" ? "error" : "success"}
          message={toastLine(
            notificationText(
              toast,
              bridge,
              claims,
              units,
              grid.status === "ready" ? { grid: grid.value, now } : undefined,
            ),
          )}
          actionLabel={opener(toast) ? copy.panel.open : undefined}
          onAction={openToast}
          onDismiss={flow.dropToast}
        />
      )}
      {share && (
        <SharePaySheet
          requestId={share}
          onClose={() => setShare(undefined)}
          onAddMoney={(amountAtomic) => {
            setShare(undefined)
            addMoneyFor(share, amountAtomic)
          }}
        />
      )}
    </div>
  )
}
