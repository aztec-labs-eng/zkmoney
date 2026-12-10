import {
  GradientInitialAvatar,
  Icon,
  Spinner,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { useCallback } from "react"
import { useNavigate } from "react-router-dom"
import type { NotificationEntry, OperationRecord } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { fmt } from "../../../lib/fmt"
import { rowTimestamp } from "../../parts/format"
import { Modal } from "../../parts/Modal"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"
import { notificationText } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { flowCopy } from "@obsidion/wallet-features/operations/operationCopy"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import type { Bell } from "@obsidion/wallet-features/notifications/notifications"
import {
  selectBellList,
  type BellFlow,
  type NotificationScope,
} from "@obsidion/wallet-features/flows/notifications/bellFlow"
import { useSession } from "../../../session/session"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { openTicketClaimReview } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { TabLine, type TabPlace } from "../../operations/TabLine"
import { notificationRoute } from "./notificationRoute"
import styles from "./NotificationsPanel.module.css"

/** Panel visibility, the page's, so any flow can open what the bell owns. */
export function useNotificationsPanelOpen(): [boolean, (open: boolean) => void] {
  const open = useSession().page.notificationsOpen
  return [useStore(open), open.set]
}

/** SF Symbol names the entries carry → web-ds glyphs. */
const ICON: Record<string, string> = {
  "arrow.down.left": "receive",
  "arrow.up.right": "send",
  "link": "link",
  "checkmark.circle": "check-circle",
  "checkmark.circle.fill": "check-circle",
  "exclamationmark.triangle": "alert-triangle",
  "exclamationmark.triangle.fill": "alert-triangle",
  "arrow.uturn.backward": "reply",
  "person.crop.circle.badge.plus": "user-follow",
  "clock.arrow.circlepath": "history-clock",
  "key": "passkey",
  "ladybug": "bug",
}

/** What opening an entry does; null when it has nothing to open here. */
export type EntryOpener = (entry: NotificationEntry) => (() => void) | null

/** The wallet's opener: every entry's detail is a route. */
export function useRouteOpener(): EntryOpener {
  const navigate = useNavigate()
  const session = useSession()
  const { paylinkSweep: sweep } = session
  return useCallback(
    (entry: NotificationEntry) => {
      const route = notificationRoute(entry, session)
      return route
        ? () => {
            if (route.migration)
              openMigrationDialog(route.migration === "residuals" ? "residuals" : undefined)
            if (route.activate) openTicketClaimReview(session)
            if (route.recheckLinks) sweep.recheck()
            if (route.to) navigate(route.to, route.state ? { state: route.state } : undefined)
          }
        : null
    },
    [navigate, sweep, session],
  )
}

/** What the bell lists for its scope: running operations and entries, newest first. */
export function useNotificationList(scope?: NotificationScope) {
  const select = useCallback((bell: Bell) => selectBellList(bell, scope), [scope])
  const { running, entries } = useStore(useSession().bell, select)
  return { running, entries, unreadCount: entries.filter((e) => !e.read).length }
}

export function NotificationsPanel({
  flow,
  onClose,
  openEntry,
  place,
  scope,
}: {
  /** The bell's commands. */
  flow: Pick<BellFlow, "dismiss" | "opened" | "clearAll">
  onClose: () => void
  openEntry?: EntryOpener
  place?: TabPlace
  scope?: NotificationScope
}) {
  const byRoute = useRouteOpener()
  const opener = openEntry ?? byRoute
  const phone = usePhoneLayout()
  const { entries, running, unreadCount } = useNotificationList(scope)
  const { dismiss, opened, clearAll } = flow
  const rows = [
    ...running.map((op) => ({ key: op.operationId, time: op.startedAt, op, entry: undefined })),
    ...entries.map((entry) => ({ key: entry.id, time: entry.timestampMs, op: undefined, entry })),
  ].sort((a, b) => b.time - a.time)

  const open = (entry: NotificationEntry) => {
    opened(entry)
    onClose()
    opener(entry)?.()
  }

  const content = (
    <>
      <div className={styles.notificationsHead}>
        <span>{copy.panel.title}</span>
        <span className={styles.notificationsHeadActions}>
          {unreadCount > 0 && (
            <span className={styles.notificationsNew}>
              {fmt(copy.panel.new, { count: unreadCount })}
            </span>
          )}
          {entries.some((e) => !e.pending) && (
            <button
              type="button"
              className="zkm-btn-reset ww-notifications__clear"
              onClick={clearAll}
            >
              {copy.panel.clearAll}
            </button>
          )}
          {phone && <TopNavIconButton icon="x" ariaLabel={copy.panel.close} onClick={onClose} />}
        </span>
      </div>
      <div className={styles.notificationsList}>
        {rows.length === 0 && <p className={styles.notificationsEmpty}>{copy.panel.empty}</p>}
        {rows.map(({ key, op, entry }) =>
          op ? (
            <OperationRow key={key} operation={op} place={place} />
          ) : (
            <EntryRow key={key} entry={entry!} onOpen={open} onDismiss={dismiss} />
          ),
        )}
      </div>
    </>
  )
  return phone ? (
    <Modal variant="bare" label={copy.panel.title} className="ww-notifications" onClose={onClose}>
      {content}
    </Modal>
  ) : (
    <div className="ww-notifications" role="dialog" aria-label={copy.panel.title}>
      {content}
    </div>
  )
}

function EntryRow({
  entry,
  onOpen,
  onDismiss,
}: {
  entry: NotificationEntry
  onOpen: (entry: NotificationEntry) => void
  onDismiss: (id: string) => void
}) {
  const { title, description } = notificationText(entry, acrossBridge(useSession().page.config))
  // A split share names its requester, and an owed one is paid from its row.
  const share = entry.about.kind === "splitShare" ? entry.about.request : undefined
  const today = useStore(useSession().page.wallClock, localDay)
  return (
    <div className="ww-notifications__item">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-notifications__row"
        onClick={() => onOpen(entry)}
      >
        {share ? (
          <GradientInitialAvatar
            name={share.contactTag}
            colors={avatarColors(share.contactTag)}
            size={44}
          />
        ) : (
          <div className="zkm-avatar__disc zkm-activity-row__glyph">
            <Icon name={ICON[entry.icon] ?? "bell"} size={20} color="#fff" />
          </div>
        )}
        <span className={styles.notificationsBody}>
          <span className="ww-notifications__title">{title}</span>
          <span className="ww-notifications__desc">{description}</span>
        </span>
        {!share && (
          <span className="ww-notifications__time">
            {entry.pending ? <Spinner size={14} /> : rowTimestamp(entry.timestampMs, today)}
          </span>
        )}
        {!share && !entry.read && (
          <span className="ww-notifications__dot" aria-label={copy.panel.unread} />
        )}
      </button>
      {share?.status === "pending" && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-noncontacts__action ww-noncontacts__action--primary"
          onClick={() => onOpen(entry)}
        >
          {copy.splitShare.pay}
        </button>
      )}
      {/* Live rows have no dismiss: they leave when the work settles. */}
      {!entry.pending && (
        <button
          type="button"
          aria-label={copy.panel.dismiss}
          className="zkm-btn-reset ww-notifications__dismiss"
          onClick={() => onDismiss(entry.id)}
        >
          <Icon name="x" size={14} strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}

/** Where a running operation is, off its record: the tab line says once it is sent. */
function stageOf(operation: OperationRecord): string | undefined {
  if (operation.state !== "local") return undefined
  return operation.provingStartedAt === undefined ? copy.panel.preparing : copy.panel.proving
}

/** A transaction still in progress, read off its operation. */
function OperationRow({ operation, place }: { operation: OperationRecord; place?: TabPlace }) {
  const flow = flowCopy(operation.flow)
  const stage = stageOf(operation)
  return (
    <div className="ww-notifications__item" role="status">
      <div className="ww-notifications__row">
        <div className="zkm-avatar__disc zkm-activity-row__glyph">
          <Icon name={ICON[flow.icon] ?? "bell"} size={20} color="#fff" />
        </div>
        <span className={styles.notificationsBody}>
          <span className="ww-notifications__title">{flow.live}</span>
          <span className="ww-notifications__desc">
            {stage && stage !== flow.live
              ? fmt(copy.panel.operation, { summary: operation.summary, stage })
              : operation.summary}
          </span>
          <TabLine operationId={operation.operationId} place={place} />
        </span>
        <span className="ww-notifications__time">
          <Spinner size={14} />
        </span>
      </div>
    </div>
  )
}
