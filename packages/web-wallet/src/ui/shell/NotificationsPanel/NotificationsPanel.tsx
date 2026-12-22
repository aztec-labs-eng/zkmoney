import {
  CountBadge,
  EmptyState,
  GradientInitialAvatar,
  NotificationRow,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { UNREAD, type NotificationEntry, type OperationRecord } from "@obsidion/front-core"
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
import { useClaimSources } from "@obsidion/wallet-features/flows/notifications/useClaimSources"
import { useAssetUnits } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { useLandingAssets } from "@obsidion/wallet-features/flows/invest/useInvest"
import { useContactDirectory } from "../../../session/contacts"
import { notificationLanding } from "@obsidion/wallet-features/flows/notifications/notificationLanding"
import { notificationRoute } from "./notificationRoute"
import styles from "./NotificationsPanel.module.css"
import { savedTagName } from "@obsidion/wallet-features/contactName"

export function useNotificationsPanelOpen(): [boolean, (open: boolean) => void] {
  const open = useSession().page.notificationsOpen
  return [useStore(open), open.set]
}

const SENT = "arrow-up-right"
const RECEIVED = "arrow-down-left"
const DEPOSIT = "arrow-down"
const WITHDRAWAL = "arrow-line-right"

const ICON: Record<string, string> = {
  "arrow.down.left": RECEIVED,
  "arrow.up.right": SENT,
  "link": "link",
  "checkmark.circle": "check-bold",
  "checkmark.circle.fill": "check-bold",
  "exclamationmark.triangle": "alert-triangle",
  "exclamationmark.triangle.fill": "alert-triangle",
  "arrow.uturn.backward": "reply",
  "person.crop.circle.badge.plus": "user-plus",
  "clock.arrow.circlepath": "history-clock",
  "key": "passkey",
  "ladybug": "bug",
}

const FLOW_GLYPH: Record<string, string> = {
  "send": SENT,
  "withdraw": WITHDRAWAL,
  "old-version-withdraw": WITHDRAWAL,
  "paylink-claim-l1": WITHDRAWAL,
  "deposit-refund": WITHDRAWAL,
  "savings": SENT,
  "backup-move": SENT,
  "paylink-claim": RECEIVED,
  "paylink-reclaim": RECEIVED,
  "deposit": DEPOSIT,
  "migration": DEPOSIT,
  "migration-arrival": DEPOSIT,
}

const DONE = "check-bold"

function entryGlyph(entry: NotificationEntry): string {
  const icon = ICON[entry.icon] ?? "bell"
  if (icon !== SENT && icon !== RECEIVED) return icon
  if (!entry.pending && entry.severity === "success") return DONE
  const { about } = entry
  switch (about.kind) {
    case "operation":
      return FLOW_GLYPH[about.record.flow] ?? icon
    case "bridgeLive":
    case "bridgeEnded":
      if (about.item.kind !== "bridge.withdrawal") return DEPOSIT
      return about.item.record.skyMove || about.move ? SENT : WITHDRAWAL
    case "oldVersionWithdrawal":
      return WITHDRAWAL
    case "registrationLive":
    case "upgradeRun":
    case "bridgeInEnded":
      return DEPOSIT
    case "paymentBridgeEnded":
      return SENT
    default:
      return icon
  }
}

export type EntryOpener = (entry: NotificationEntry) => (() => void) | null

export function useRouteOpener(): EntryOpener {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const session = useSession()
  const claims = useClaimSources(session, useContactDirectory().contacts)
  const units = useAssetUnits(session)
  const assets = useLandingAssets(session)
  const { paylinkSweep: sweep } = session
  return useCallback(
    (entry: NotificationEntry) => {
      const route = notificationRoute(entry, session, claims, units, assets)
      return route
        ? () => {
            if (route.migration)
              openMigrationDialog(route.migration === "residuals" ? "residuals" : undefined)
            if (route.activate) openTicketClaimReview(session)
            if (route.recheckLinks) sweep.recheck()
            if (route.to)
              navigate(route.to, {
                replace: route.to.split(/[?#]/)[0] === pathname,
                state: route.state,
              })
          }
        : null
    },
    [navigate, pathname, sweep, session, claims, units, assets],
  )
}

export function useNotificationList(scope?: NotificationScope) {
  const select = useCallback((bell: Bell) => selectBellList(bell, scope), [scope])
  const { running, entries } = useStore(useSession().bell, select)
  return { running, entries, unreadCount: entries.filter((e) => !e.read).length }
}

export function NotificationsPanel({
  flow,
  onClose,
  openEntry,
  scope,
}: {
  flow: Pick<BellFlow, "dismiss" | "opened" | "clearAll">
  onClose: () => void
  openEntry?: EntryOpener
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
        <span className={styles.notificationsTitle}>{copy.panel.title}</span>
        <span className={styles.notificationsHeadActions}>
          {unreadCount > 0 && (
            <CountBadge count={unreadCount} text={fmt(copy.panel.new, { count: unreadCount })} />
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
          {phone && (
            <TopNavIconButton
              variant="sheet"
              icon="x"
              ariaLabel={copy.panel.close}
              onClick={onClose}
            />
          )}
        </span>
      </div>
      <div className={styles.notificationsList}>
        {rows.length === 0 && <EmptyState body={copy.panel.empty} />}
        {rows.map(({ key, op, entry }) =>
          op ? (
            <OperationRow key={key} operation={op} />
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
  const session = useSession()
  const claims = useClaimSources(session, useContactDirectory().contacts)
  const units = useAssetUnits(session)
  const grid = useStore(entry.about.kind === "bridgeLive" ? session.page.slotGrid : UNREAD)
  const now = useStore(session.page.wallClock)
  const assets = useLandingAssets(session)
  const { title, description } = notificationText(
    entry,
    acrossBridge(session.page.config),
    claims,
    units,
    grid.status === "ready" ? { grid: grid.value, now } : undefined,
  )
  const share = entry.about.kind === "incomingRequest" ? entry.about.request : undefined
  const today = useStore(useSession().page.wallClock, localDay)
  const landing = notificationLanding(entry, assets)
  return (
    <NotificationRow
      icon={entryGlyph(entry)}
      avatar={
        share && (
          <GradientInitialAvatar
            name={savedTagName(share.contactTag, claims.contacts) ?? share.contactTag}
            size={36}
          />
        )
      }
      title={title}
      description={description}
      time={share ? undefined : rowTimestamp(entry.timestampMs, today)}
      status={entry.pending ? "pending" : entry.read || share ? undefined : "unread"}
      statusLabel={entry.pending ? copy.panel.pending : copy.panel.unread}
      onOpen={() => onOpen(entry)}
      chevron={landing !== undefined}
      action={
        share?.status === "pending" && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-noncontacts__action ww-noncontacts__action--primary"
            onClick={() => onOpen(entry)}
          >
            {copy.incomingRequest.pay}
          </button>
        )
      }
      onDismiss={entry.pending ? undefined : () => onDismiss(entry.id)}
      dismissLabel={copy.panel.dismiss}
    />
  )
}

function stageOf(operation: OperationRecord): string | undefined {
  if (operation.state !== "local") return undefined
  return operation.provingStartedAt === undefined ? copy.panel.preparing : copy.panel.proving
}

function OperationRow({ operation }: { operation: OperationRecord }) {
  const flow = flowCopy(operation.flow)
  const stage = stageOf(operation)
  const today = useStore(useSession().page.wallClock, localDay)
  const sent = operation.state === "sent"
  return (
    <NotificationRow
      icon={FLOW_GLYPH[operation.flow] ?? ICON[flow.icon] ?? "bell"}
      title={sent ? copy.panel.confirming : flow.live}
      description={
        stage && stage !== flow.live && operation.summary
          ? fmt(copy.panel.operation, { summary: operation.summary, stage })
          : operation.summary || stage
      }
      time={rowTimestamp(operation.startedAt, today)}
      status="pending"
      statusLabel={copy.panel.pending}
    />
  )
}
