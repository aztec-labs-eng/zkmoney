/**
 * The bell as a selector: entries read off the records and the events, joined with what the user
 * did with each. Nothing here is stored; the view words each entry from its `about`.
 */
import { TokenActionEnum } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { OldVersionWithdrawal } from "../../core/migration/OldVersionWithdrawalStorage"
import { operationIndex } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import type { PendingRegistrationRecord } from "../registration/registrationRecord"
import {
  depositOwed,
  registrationStage,
  type RegistrationStage,
} from "../../core/services/registration/registrationStage"
import {
  sipaReasonShown,
  type SipaProcessingKind,
} from "../../core/services/deposits/sipaProcessing"
import type { TokenTransaction, Transaction } from "../../types/transactions"
import { rowKey } from "../transfers/transfers"
import type { BridgeInRecord } from "../../core/services/crossChain/types"
import { backupAddTiming } from "../backup/backupAddQuote"
import {
  rotationAsks,
  rotationLanding,
  rotationPaying,
  rotationStep,
  type BackupRotationRecord,
} from "../backup/backupRotations"
import { isBridgeInPending } from "../deposits/bridgeIns"
import type { Loaded } from "../store/recordSource"
import type { PaylinkRecord } from "../paylinks/paylinkTransition"
import type { BugReport } from "../bugReports/bugReports"
import type { PaymentRequest } from "../messaging/requests"
import {
  bridgeEntries,
  recoveredWithdrawalIds,
  type BridgeAbout,
  type BridgeEntry,
  type BridgeSources,
  type BridgeTarget,
} from "./notificationBridge"
import {
  isOld,
  NOTIFICATION_WINDOW_MS,
  type NotificationEvent,
  type Notifications,
  type NotificationState,
  type Stampable,
} from "./notifications"
import { isMoveFromPrevious, isReceiveAtPrevious } from "../feed/feedRules"
import { isFromNonContact } from "../feed/activityFeed"
import { task, type Task } from "../runtime/runtime"
import { derived, type ReadonlyStore } from "../store/store"
import type { RecordSet } from "../store/persistentStore"

export type NotificationSeverity = "info" | "success" | "error"

export type NotificationTarget =
  | BridgeTarget
  | { type: "upgrade.run"; run: string }
  /** `row` names a transaction's later transfer by its Activity key; without it, the first opens. */
  | { type: "transfer.txDetail"; txHash: string; row?: string }
  | { type: "transfer.pending" }
  | { type: "paylink.claimed"; txHash: string }
  | { type: "paylink.reclaimable"; txHash: string }
  | { type: "reorg.txDetail"; txHash: string }
  | { type: "contact.added"; contactId: string }
  | { type: "migration.residuals" }
  | { type: "migration.run" }
  | { type: "registration.pending"; tag: string }
  | { type: "withdraw.oldVersion"; id: string }
  | { type: "request.share"; requestId: string }
  | { type: "request.pay"; requestId: string }
  /** The chat with whoever holds `tag`, a contact or not. */
  | { type: "contact.chat"; tag: string }
  | { type: "split.detail"; index: number }
  | { type: "bridgeIn.detail"; id: string }
  | { type: "backup.add" }
  | { type: "previous.move" }
  | { type: "bugReport.list" }

export type RegistrationLiveStage = Exclude<RegistrationStage, "reserved" | "registered" | "failed">

/** What an entry reports; the view words it. */
export type NotificationAbout =
  | BridgeAbout
  | {
      kind: "registrationLive"
      tag: string
      stage: RegistrationLiveStage
      reason?: SipaProcessingKind
    }
  | { kind: "registrationEnded"; tag: string; registered: boolean }
  | { kind: "receive"; tx: TokenTransaction }
  | { kind: "paylinkClaimed"; link: PaylinkRecord }
  | { kind: "operation"; record: OperationRecord }
  /** A "Withdraw to Ethereum" run from old versions. */
  | { kind: "oldVersionWithdrawal"; record: OldVersionWithdrawal }
  /** A bridge-in from another chain filled, or came back. */
  | { kind: "bridgeInEnded"; record: BridgeInRecord }
  /** A bridge-in that pays someone else's deposit address filled, or came back. */
  | { kind: "paymentBridgeEnded"; record: BridgeInRecord }
  /** A backup add: its tracker step while it runs, then how it ended. */
  | {
      kind: "backupAdd"
      step: 2 | 3 | 4
      outcome?: "protected" | "stopped" | "attention"
      /** While it runs: it waits on the user's approval or payment, or on a network past its time. */
      waiting?: "you" | "delayed"
    }
  /** Funds at the account's earlier address: moving, left to move, or moved. */
  | { kind: "previousMove"; state: PreviousMove["state"] }
  /** A bug report this device sent that the team marked fixed. */
  | { kind: "bugReportFixed"; report: BugReport }
  /** A contact's request of this account, a split share or not: owed, then paid. */
  | { kind: "incomingRequest"; request: PaymentRequest }
  /** A payer said they paid one of the account's request links or split shares another way. */
  | { kind: "claimedPaid"; request: PaymentRequest }
  /** A payer declined a request or a split share of the account's. */
  | { kind: "requestDeclined"; request: PaymentRequest }
  /** `link`: the link a reclaim notice names. A backup add's ending lists as `backupAdd`. */
  | {
      kind: "event"
      event: Exclude<NotificationEvent, { kind: "backupAddEnded" }>
      link?: PaylinkRecord
    }

export interface NotificationEntry {
  id: string
  about: NotificationAbout
  timestampMs: number
  severity: NotificationSeverity
  icon: string
  /** Work still in flight: the row spins, and it cannot be dismissed. */
  pending: boolean
  read: boolean
  /** When the entry was first listed; an operation's is its ending. */
  firstSeenAt: number
  target: NotificationTarget
}

export interface NotificationSources extends BridgeSources {
  rows: readonly Transaction[]
  /** The links the bell reads: the open ones and those claimed lately. */
  links: readonly PaylinkRecord[]
  oldVersionWithdrawals: readonly OldVersionWithdrawal[]
  /** This device's backup adds; `unread` until they load, and after a read failed. */
  rotations: readonly BackupRotationRecord[] | "unread"
  /** The move of funds left at the account's earlier address, as the wallet's watcher reads it. */
  previousMove?: PreviousMove
  registrations: readonly PendingRegistrationRecord[]
  /** The bug reports this device sent. */
  bugReports: readonly BugReport[]
  bridgeIns: Loaded<BridgeInRecord>
  /** The account's requests: the bell lists those its contacts made of it. */
  requests: readonly PaymentRequest[]
  /**
   * Lowercased tags of the contacts the user added: the bell lists only the shares they sent, and a
   * share from anyone else waits in the inbox for requests from people outside the contacts.
   */
  contactTags: ReadonlySet<string>
  /** The active wallet's L2 address: its registration is the one reported. */
  account?: string
  /**
   * Ended operations, dismissed ones included, and the ones still running. An entry another one
   * covers stays hidden whatever the user did with the cover. `records` holds every operation,
   * background ones included. A backup add's step reads its sends there, because a send the version
   * 2 step carried runs in the background, and a sent withdrawal is not listed as running.
   */
  operations: {
    ended: readonly OperationRecord[]
    running: readonly OperationRecord[]
    records: readonly OperationRecord[]
  }
  /**
   * Every source above has loaded, so an entry missing from the list is gone, and the history replay
   * is in, so an entry listed later is new. A failed read of the backup adds counts as loaded: the
   * bell lists the rest without them.
   */
  loaded: boolean
}

/**
 * Funds at the account's earlier address, after a backup add moved the account: a move running,
 * holdings worth moving left that this session can move, or the last move done.
 */
export interface PreviousMove {
  address: string
  state: "moving" | "left" | "moved"
}

/** An entry before the join; `timestampMs` unset takes its first sighting. */
export interface DerivedNotification extends Stampable {
  about: NotificationAbout
  timestampMs?: number
  severity: NotificationSeverity
  icon: string
  pending: boolean
  target: NotificationTarget
}

const lower = (hash: string) => hash.toLowerCase()

export const claimedNotificationId = (txHash: string) => `paylink:claimed:${lower(txHash)}`

const claimReversedId = (txHash: string) => `paylink:claim-reversed:${lower(txHash)}`

export const reorgFailedId = (txHash: string, epoch = 0) => `reorg:failed:${lower(txHash)}:${epoch}`

function registrationEntries(sources: NotificationSources, now: number): DerivedNotification[] {
  const account = sources.account?.toLowerCase()
  const record = account
    ? sources.registrations.find((r) => r.l2Address.toLowerCase() === account)
    : undefined
  if (!record) return []
  const address = record.sipaAddress.toLowerCase()
  const deposit = sources.deposits.records.find((d) => d.sipaAddress.toLowerCase() === address)
  const stage = registrationStage(record, { deposit, burns: sources.withdrawals.records })
  if (depositOwed(stage)) return []
  // Keyed by the name: a second name the account registers gets rows of its own.
  const id = `registration:${record.account.toLowerCase()}:${record.nameHash.toLowerCase()}`
  const claim = { type: "registration.pending", tag: record.tag } as const
  if (stage === "registered" || stage === "failed") {
    const registered = stage === "registered"
    return [
      {
        id,
        about: { kind: "registrationEnded", tag: record.tag, registered },
        timestampMs: record.endTime,
        severity: registered ? "success" : "error",
        icon: registered ? "checkmark.circle" : "exclamationmark.triangle",
        pending: false,
        // Registered, there is nothing left to claim: the row opens the deposit's detail.
        target: registered
          ? { type: "bridge.txDetail", bridgeKind: "deposit", sourceId: address }
          : claim,
        settledAt: record.endTime,
      },
    ]
  }
  const processing = sources.processing.get(address)
  const waiting =
    (stage === "received" || stage === "sweeping") &&
    !!deposit &&
    sipaReasonShown(processing, deposit, now)
  return [
    {
      id: `${id}:live`,
      about: {
        kind: "registrationLive",
        tag: record.tag,
        stage,
        ...(waiting && processing ? { reason: processing.reason.kind } : {}),
      },
      timestampMs: record.fundedAt ?? record.startTime,
      severity: "info",
      icon: "arrow.down.left",
      pending: true,
      target: claim,
    },
  ]
}

const backupAddId = (record: BackupRotationRecord) => `backup-add:${record.attemptId}`

/** How a backup add ended for good; unset while it runs or waits for the user. */
const backupAddEnd = (record: BackupRotationRecord) =>
  record.phase === "done"
    ? "protected"
    : record.phase === "conflict" || record.phase === "recovered"
    ? "stopped"
    : undefined

/** A backup add's ending as the bell lists it, from its record or, once that is gone, its fact. */
const backupAddEnding = (
  id: string,
  step: 2 | 3 | 4,
  outcome: "protected" | "stopped" | "attention",
  at: number,
): DerivedNotification => ({
  id,
  about: { kind: "backupAdd", step, outcome },
  timestampMs: at,
  severity: outcome === "protected" ? "success" : "error",
  icon: outcome === "protected" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill",
  pending: false,
  target: { type: "backup.add" },
  settledAt: at,
})

/**
 * One entry per backup add: live on the tracker's step while it runs, then protected, stopped, or
 * held for the user. Each ending is an id of its own, so it rings once.
 */
function backupAddEntries(sources: NotificationSources, now: number): DerivedNotification[] {
  if (sources.rotations === "unread") return []
  const ops = operationIndex(sources.operations.records)
  return sources.rotations.map((record) => {
    const id = backupAddId(record)
    const step = rotationStep(record, record.phase, ops)
    const target = { type: "backup.add" } as const
    const end = backupAddEnd(record)
    if (end) return backupAddEnding(id, step, end, record.updatedAt)
    // A sweep the route check refuses is a delay the add waits out, as the sheet shows it.
    if (record.phase === "attention" && record.attention !== "route") {
      // One id per hold, which a save in the same hold, such as a poll's, keeps. A record held
      // before holds were stamped keeps its attempt's time.
      const since = record.heldAt ?? record.createdAt
      return backupAddEnding(`${id}:attention:${since}`, step, "attention", since)
    }
    const you =
      record.phase === "created" ||
      (record.phase === "published" &&
        !rotationLanding(record, ops) &&
        !rotationPaying(record, ops)) ||
      (step === 4 && rotationAsks(record, ops) > 0)
    const waiting = you ? "you" : backupAddTiming(record, ops, now)?.delayed ? "delayed" : undefined
    return {
      id: `${id}:live`,
      about: { kind: "backupAdd", step, ...(waiting && { waiting }) },
      timestampMs: record.createdAt,
      severity: "info",
      icon: "key",
      pending: true,
      target,
    }
  })
}

/**
 * The earlier address's move: live while it runs or while funds are left to move, then moved. The
 * ending is an id of its own, so it rings once.
 */
function previousMoveEntries({ previousMove: move }: NotificationSources): DerivedNotification[] {
  if (!move) return []
  const id = `previous-move:${move.address.toLowerCase()}`
  const about = { kind: "previousMove", state: move.state } as const
  const target = { type: "previous.move" } as const
  if (move.state === "moved")
    return [
      { id, about, severity: "success", icon: "checkmark.circle.fill", pending: false, target },
    ]
  return [
    {
      id: `${id}:${move.state}`,
      about,
      severity: "info",
      icon: "arrow.up.right",
      pending: true,
      target,
    },
  ]
}

/** One entry per withdrawal of old-version funds: pending while it sends, then its outcome. */
function oldVersionWithdrawalEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.oldVersionWithdrawals.map((record) => {
    const sending = record.phase === "sending"
    const done = record.phase === "done"
    return {
      id: `old-version-withdrawal:${record.id}`,
      about: { kind: "oldVersionWithdrawal", record },
      timestampMs: record.startTime,
      severity: sending ? "info" : done ? "success" : "error",
      icon: sending ? "arrow.up.right" : done ? "checkmark.circle.fill" : "xmark.circle.fill",
      pending: sending,
      target: { type: "withdraw.oldVersion", id: record.id },
    }
  })
}

/** One entry per sent bridge-in's ending: filled, refunded, expired or failed. */
function bridgeInEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.bridgeIns.records.flatMap((record): DerivedNotification[] => {
    // A rebuilt one ended on another device, which reported it.
    if (
      isBridgeInPending(record) ||
      record.endTime === undefined ||
      record.replayed ||
      !record.originTxHash
    )
      return []
    const filled = record.status === "filled"
    return [
      {
        id: `${record.id}:${record.status}`,
        about: record.pays
          ? { kind: "paymentBridgeEnded", record }
          : { kind: "bridgeInEnded", record },
        timestampMs: record.endTime,
        severity: filled ? "success" : "info",
        icon: filled
          ? "checkmark.circle.fill"
          : record.status === "failed"
          ? "xmark.circle.fill"
          : "arrow.uturn.backward",
        pending: false,
        target: { type: "bridgeIn.detail", id: record.id },
        settledAt: record.endTime,
      },
    ]
  })
}

/** One entry per bug report the team marked fixed; it rings when first seen, whatever its age. */
function bugReportEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.bugReports.flatMap((report): DerivedNotification[] =>
    report.fixedAt === undefined
      ? []
      : [
          {
            id: `bug-report:fixed:${report.id}`,
            about: { kind: "bugReportFixed", report },
            timestampMs: report.fixedAt,
            severity: "success",
            icon: "ladybug",
            pending: false,
            target: { type: "bugReport.list" },
          },
        ],
  )
}

/**
 * One entry per request a contact made of this account, a split share or not, under one id while
 * it is owed and once it is paid. A request first listed paid after the window, as a restored
 * device reads one, never rings.
 */
function incomingRequestEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.requests.flatMap((request): DerivedNotification[] => {
    if (request.direction !== "incoming") return []
    if (isFromNonContact(request, sources.contactTags)) return []
    if (request.status !== "pending" && request.status !== "fulfilled") return []
    const paid = request.status === "fulfilled"
    return [
      {
        id: `${request.splitShare ? "split-share" : "incoming-request"}:${lower(request.id)}`,
        about: { kind: "incomingRequest", request },
        timestampMs: request.createdAt,
        severity: paid ? "success" : "info",
        icon: paid ? "checkmark.circle.fill" : "arrow.up.right",
        pending: false,
        target: { type: "request.pay", requestId: request.id },
        ...(paid && { settledAt: request.createdAt }),
      },
    ]
  })
}

/**
 * One entry per request link or split share of the account's that a payer said they paid another
 * way, as of when they said it. Its row opens the split, or the link's sheet.
 */
function claimedPaidEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.requests.flatMap((request): DerivedNotification[] => {
    const claim = request.claimedPaid
    if (request.direction !== "outgoing" || !claim || request.unlisted) return []
    if (request.status === "cancelled") return []
    return [
      {
        id: `claimed-paid:${lower(request.id)}`,
        about: { kind: "claimedPaid", request },
        timestampMs: claim.at,
        severity: "info",
        icon: "checkmark.circle.fill",
        pending: false,
        target: request.split
          ? { type: "split.detail", index: request.split.index }
          : { type: "request.share", requestId: request.id },
        settledAt: claim.at,
      },
    ]
  })
}

/**
 * One entry per request or split share of the account's that its payer declined, as of when they did.
 * Its row opens the split, or the chat with the payer, which both show it declined.
 */
function declinedEntries(sources: NotificationSources): DerivedNotification[] {
  return sources.requests.flatMap((request): DerivedNotification[] => {
    const { declinedAt, split } = request
    if (request.status !== "declined" || declinedAt === undefined) return []
    return [
      {
        id: `request-declined:${lower(request.id)}`,
        about: { kind: "requestDeclined", request },
        timestampMs: declinedAt,
        severity: "info",
        icon: "xmark.circle.fill",
        pending: false,
        target: split
          ? { type: "split.detail", index: split.index }
          : { type: "contact.chat", tag: request.contactTag },
        settledAt: declinedAt,
      },
    ]
  })
}

/** A receive the bell leaves out: the wallet's own move, or funds waiting on its previous account. */
const quietReceive = (tx: Transaction, previousAccount?: string) =>
  isMoveFromPrevious(tx, previousAccount) || isReceiveAtPrevious(tx, previousAccount)

function rowEntries(
  sources: NotificationSources,
  reversed: ReadonlySet<string>,
): DerivedNotification[] {
  const out: DerivedNotification[] = []
  for (const tx of sources.rows) {
    if (!tx.txHash) continue
    if (
      (tx as TokenTransaction).action === "receive" &&
      !quietReceive(tx, sources.previousAccount)
    ) {
      const key = rowKey(tx)
      out.push({
        id: `transfer:receive:${lower(key)}`,
        about: { kind: "receive", tx: tx as TokenTransaction },
        timestampMs: tx.timestamp,
        severity: "success",
        icon: "arrow.down.left",
        pending: false,
        target: {
          type: "transfer.txDetail",
          txHash: tx.txHash,
          ...(key === tx.txHash ? {} : { row: key }),
        },
        settledAt: tx.timestamp,
      })
    }
  }
  // A claim a reorg reverted keeps its entry beside the reversal. The creator's own claim is not
  // news to them.
  for (const link of sources.links) {
    const { txHash } = link
    if (!txHash || link.claimedBy === "self") continue
    if (!link.isClaimed && !reversed.has(lower(txHash))) continue
    out.push({
      id: claimedNotificationId(txHash),
      about: { kind: "paylinkClaimed", link },
      timestampMs: link.claimedAt,
      severity: "success",
      icon: "checkmark.circle",
      pending: false,
      target: { type: "paylink.claimed", txHash },
      settledAt: link.claimedAt ?? link.timestamp,
    })
  }
  return out
}

function eventEntry(
  event: NotificationEvent,
  links: readonly PaylinkRecord[],
): DerivedNotification {
  if (event.kind === "backupAddEnded") {
    const { step, outcome, endedAt } = event.data
    return backupAddEnding(event.id, step, outcome, endedAt)
  }
  const entry = (
    severity: NotificationSeverity,
    icon: string,
    target: NotificationTarget,
    link?: PaylinkRecord,
  ): DerivedNotification => ({
    id: event.id,
    about: { kind: "event", event, ...(link && { link }) },
    timestampMs: event.at,
    pending: false,
    severity,
    icon,
    target,
  })
  switch (event.kind) {
    case "reorg": {
      const target = { type: "reorg.txDetail", txHash: event.data.txHash } as const
      const { outcome } = event.data
      if (outcome === "failed") return entry("error", "exclamationmark.triangle", target)
      return entry("success", "checkmark.circle", target)
    }
    case "contactAdded": {
      const target = { type: "contact.added", contactId: event.data.contactId } as const
      return entry("success", "person.crop.circle.badge.plus", target)
    }
    case "claimReversed":
      return entry("info", "arrow.uturn.backward", {
        type: "paylink.claimed",
        txHash: event.data.txHash,
      })
    case "reclaimable": {
      const { txHash } = event.data
      const link = links.find((l) => !!l.txHash && lower(l.txHash) === lower(txHash))
      return entry("info", "clock.arrow.circlepath", { type: "paylink.reclaimable", txHash }, link)
    }
    case "migrationResiduals":
      return entry("info", "clock.arrow.circlepath", { type: "migration.residuals" })
    case "migrationRun": {
      const { stop } = event.data
      const severity = stop === "needsAttention" || stop === "failed" ? "error" : "info"
      return entry(severity, "exclamationmark.circle", { type: "migration.run" })
    }
  }
}

/** Every entry the records and events make, before the join: what the `firstSeenAt` writer stamps. */
export function deriveNotifications(
  sources: NotificationSources,
  events: ReadonlyMap<string, NotificationEvent>,
  now: number,
): DerivedNotification[] {
  const reversed = new Set(
    [...events.values()].flatMap((e) => (e.kind === "claimReversed" ? [lower(e.data.txHash)] : [])),
  )
  // A reorg of a receive the bell leaves out is no news either.
  const quiet = new Set(
    sources.rows.flatMap((tx) =>
      tx.txHash && quietReceive(tx, sources.previousAccount) ? [lower(tx.txHash)] : [],
    ),
  )
  const all: (DerivedNotification | BridgeEntry)[] = [
    ...bridgeEntries(sources, now),
    ...registrationEntries(sources, now),
    ...backupAddEntries(sources, now),
    ...previousMoveEntries(sources),
    ...oldVersionWithdrawalEntries(sources),
    ...bridgeInEntries(sources),
    ...bugReportEntries(sources),
    ...incomingRequestEntries(sources),
    ...claimedPaidEntries(sources),
    ...declinedEntries(sources),
    ...rowEntries(sources, reversed),
    ...[...events.values()]
      .filter((event) => event.kind !== "reorg" || !quiet.has(lower(event.data.txHash)))
      .map((event) => eventEntry(event, sources.links)),
  ]
  const seen = new Set<string>()
  return all.filter((entry) => !seen.has(entry.id) && !!seen.add(entry.id)) as DerivedNotification[]
}

/**
 * Every source has loaded and every entry the writer stamps has its state row saved, so the bell
 * lists all it will for these records; an entry that shows after this is new.
 */
export function notificationsStamped(
  sources: NotificationSources,
  state: ReadonlyMap<string, NotificationState>,
  events: ReadonlyMap<string, NotificationEvent>,
  now: number,
  /** Ids the writer found or gave a state row, loaded or not. */
  stamped: ReadonlySet<string> = new Set(),
): boolean {
  const known = (id: string) => state.has(id) || stamped.has(id)
  if (!sources.loaded) return false
  // As the writer lists them: a finished upgrade run counts once stamped, before its value comes.
  const listed = deriveNotifications({ ...sources, upgradePricing: undefined }, events, now)
  return listed.every((e) => known(e.id) || isOld(e, known, now))
}

/** State rows the writer forgets: a recovered withdrawal's failure, so a later one rings anew. */
export function retiredNotifications(sources: NotificationSources): string[] {
  return recoveredWithdrawalIds(sources.withdrawals)
}

/** A request link's publish carries its request in its id, so its rows can open that request. */
export function requestLinkOperationId(requestId: string): string {
  return `request-link_${requestId}_${crypto.randomUUID()}`
}

function requestOfLinkOperation(operationId: string): string | undefined {
  return /^request-link_(0x[0-9a-f]+)_/.exec(operationId)?.[1]
}

function operationTarget(record: OperationRecord): NotificationTarget {
  // A request link's publish is no payment, so it has no activity row: its rows open the request.
  const requestId =
    record.flow === "request-link" ? requestOfLinkOperation(record.operationId) : undefined
  if (requestId) return { type: "request.share", requestId }
  return record.state === "settled" && record.txHash
    ? { type: "transfer.txDetail", txHash: record.txHash }
    : { type: "transfer.pending" }
}

function operationEntry(record: OperationRecord): NotificationEntry | null {
  if (record.endedAt === undefined || record.dismissedAt !== undefined) return null
  const settled = record.state === "settled"
  return {
    id: `operation:${record.operationId}`,
    about: { kind: "operation", record },
    timestampMs: record.endedAt,
    severity: settled ? "success" : "error",
    icon: settled ? "checkmark.circle.fill" : "exclamationmark.triangle.fill",
    pending: false,
    read: record.readAt !== undefined,
    firstSeenAt: record.endedAt,
    target: operationTarget(record),
  }
}

/**
 * The bell's entries, newest first. An entry shows once it has a state row, until dismissed; a
 * pending one shows while its work runs. A running leg of a fresh-address withdrawal stands for its
 * group's live row. A reorg failure is left out where an ended operation already reports the
 * failed send, or where its withdrawal burn is live again.
 */
export function selectNotifications(
  sources: NotificationSources,
  state: ReadonlyMap<string, NotificationState>,
  events: ReadonlyMap<string, NotificationEvent>,
  now: number,
): NotificationEntry[] {
  const { ended, running } = sources.operations
  const stoodFor = new Set(
    running.flatMap(({ operationId }) => {
      const group = sources.withdrawals.records.find((w) => w.operationId === operationId)?.groupId
      return group ? [`bridge:withdrawal-group:${group.toLowerCase()}:inflight`] : []
    }),
  )
  const covered = new Set([
    ...ended.flatMap((op) => (op.state === "failed" && op.txHash ? [lower(op.txHash)] : [])),
    ...sources.withdrawals.records.flatMap((w) =>
      w.phase !== "failed" && w.intent !== "registration" && w.l2TxHash ? [lower(w.l2TxHash)] : [],
    ),
  ])
  const hidden = (entry: DerivedNotification) =>
    stoodFor.has(entry.id) ||
    (entry.about.kind === "event" &&
      entry.about.event.kind === "reorg" &&
      entry.about.event.data.outcome === "failed" &&
      covered.has(lower(entry.about.event.data.txHash)))

  const entries: NotificationEntry[] = []
  for (const entry of deriveNotifications(sources, events, now)) {
    const row = state.get(entry.id)
    if (!row || (row.dismissedAt !== undefined && !entry.pending) || hidden(entry)) continue
    entries.push({
      id: entry.id,
      about: entry.about,
      timestampMs: entry.timestampMs ?? row.firstSeenAt,
      severity: entry.severity,
      icon: entry.icon,
      pending: entry.pending,
      read: row.readAt !== undefined,
      firstSeenAt: row.firstSeenAt,
      target: entry.target,
    })
  }
  for (const record of ended) {
    const entry = operationEntry(record)
    if (entry) entries.push(entry)
  }
  return entries.sort((a, b) => b.timestampMs - a.timestampMs)
}

const reorgReconfirmedId = (txHash: string, epoch: number) =>
  `reorg:reconfirmed:${lower(txHash)}:${epoch}`

/** A reorg event the bell does not hold yet, and the event it answers, which must exist first. */
export type ReorgReport = { event: NotificationEvent; answers?: string }

/**
 * The reorg events the bell does not hold yet, one per episode, from the records a reorg changed.
 * `rows` are the transfer rows a reorg demoted or failed. A payment fails once its row failed, or
 * once a pass found it overdue. It is reconfirmed once included again, if the bell
 * reported that failure: `answers` names it, and the bell may no longer hold it. A withdrawal's
 * failure is its record's to report, and its revival is reconfirmed. Only an event from the last
 * `NOTIFICATION_WINDOW_MS` is new: an older one never rings.
 */
export function reorgEvents(
  rows: readonly Transaction[],
  withdrawals: readonly WithdrawalRecord[],
  events: ReadonlyMap<string, NotificationEvent>,
  now: number,
): ReorgReport[] {
  const due = new Map<string, ReorgReport>()
  const add = (event: NotificationEvent, answers?: string) => {
    if (!events.has(event.id)) due.set(event.id, { event, answers })
  }
  const recent = (at: number) => at >= now - NOTIFICATION_WINDOW_MS
  // A transaction's rows move together, but a row filed after a reorg starts at epoch 0: the row
  // the most reorgs moved numbers the transaction's episodes.
  const byHash = new Map<string, Transaction>()
  for (const row of rows) {
    if (!row.txHash || !row.reorgEpoch) continue
    const held = byHash.get(lower(row.txHash))
    if (!held || row.reorgEpoch > (held.reorgEpoch ?? 0)) byHash.set(lower(row.txHash), row)
  }
  for (const row of byHash.values()) {
    const { txHash } = row
    const epoch = row.reorgEpoch ?? 0
    const failedAt =
      row.status === "failed" ? row.endTime : row.status === "pending" ? row.overdueAt : undefined
    if (failedAt !== undefined && recent(failedAt)) {
      const incoming = "action" in row && row.action === TokenActionEnum.RECEIVE
      add({
        id: reorgFailedId(txHash, epoch),
        at: failedAt,
        kind: "reorg",
        data: { outcome: "failed", txHash, incoming },
      })
    }
    if (row.status === "success" && row.endTime !== undefined && recent(row.endTime)) {
      add(
        {
          id: reorgReconfirmedId(txHash, epoch),
          at: row.endTime,
          kind: "reorg",
          data: { outcome: "reconfirmed", txHash, withdrawal: false },
        },
        reorgFailedId(txHash, epoch),
      )
    }
  }
  for (const record of withdrawals) {
    const { revivedAt } = record
    if (record.revivedFrom === undefined || !record.l2TxHash || revivedAt === undefined) continue
    if (!recent(revivedAt)) continue
    const txHash = record.l2TxHash
    add({
      id: reorgReconfirmedId(txHash, record.revivedFrom),
      at: revivedAt,
      kind: "reorg",
      data: { outcome: "reconfirmed", txHash, withdrawal: true },
    })
  }
  return [...due.values()]
}

/**
 * Records each event `reorgEvents` names, on each change of what it reads. One that answers
 * another is recorded only once the bell has that one.
 */
export function reorgReports(
  reorged: ReadonlyStore<RecordSet<Transaction>>,
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>,
  clock: ReadonlyStore<number>,
  notifications: Notifications,
): Task {
  const due = derived(
    [reorged, withdrawals, notifications.events, clock] as const,
    (reorged, withdrawals, events, now) =>
      reorgEvents(reorged.records, withdrawals.records, events, now),
    (a, b) => a.length === b.length && a.every((report, i) => report.event.id === b[i]?.event.id),
  )
  return task("reorgReports", {
    needs: {},
    on: { due },
    every: "once",
    backoff: WRITE_BACKOFF,
    run: async ({ due }) => {
      for (const { event, answers } of due) {
        if (answers === undefined || (await notifications.has(answers)))
          await notifications.record(event)
      }
    },
  })
}

/** True once the views hold sources: a visitor's open on first read. */
const opened = (sources: ReadonlyStore<NotificationSources | undefined>) =>
  derived([sources], (held) => held !== undefined)

/** A failed write runs again after 1 s, doubling to a minute. */
const WRITE_BACKOFF = { baseMs: 1_000, maxMs: 60_000 }

/**
 * The one writer of `firstSeenAt`: on each change of the records, the events or the clock, every
 * new entry is stamped (or left out for good when it settled before the window) and recovered
 * failures are forgotten. Every input holds saved records only, so a write whose save failed causes
 * nothing.
 */
export function notificationStamps(
  sources: ReadonlyStore<NotificationSources | undefined>,
  clock: ReadonlyStore<number>,
  notifications: Notifications,
  now: () => number,
): Task {
  return task("notificationStamps", {
    needs: {},
    when: opened(sources),
    on: { sources, tick: clock, events: notifications.events },
    every: "once",
    backoff: WRITE_BACKOFF,
    run: async ({ sources, tick, events }) => {
      if (!sources) return
      await notifications.observe(
        deriveNotifications(sources, events, tick),
        retiredNotifications(sources),
        now(),
        sources.loaded,
      )
    },
  })
}

/**
 * The backup adds whose ending the bell lists and does not yet keep as a fact. An add's record goes
 * once the user finishes or cancels it, and its ending would leave the bell with it. Its row, under
 * the same id, keeps its read state, so the fact neither rings nor reads anew.
 */
export function backupAddEndings(
  sources: NotificationSources,
  state: ReadonlyMap<string, NotificationState>,
  events: ReadonlyMap<string, NotificationEvent>,
): NotificationEvent[] {
  if (sources.rotations === "unread") return []
  const ops = operationIndex(sources.operations.records)
  return sources.rotations.flatMap((record) => {
    const id = backupAddId(record)
    const outcome = backupAddEnd(record)
    if (!outcome || !state.has(id) || events.has(id)) return []
    const step = rotationStep(record, record.phase, ops)
    const at = record.updatedAt
    return [{ id, at, kind: "backupAddEnded" as const, data: { step, outcome, endedAt: at } }]
  })
}

/** Records each ending `backupAddEndings` names, on each change of what it reads. */
export function backupAddEndingReports(
  sources: ReadonlyStore<NotificationSources | undefined>,
  notifications: Notifications,
): Task {
  const due = derived(
    [sources, notifications.state, notifications.events] as const,
    (sources, state, events) => (sources ? backupAddEndings(sources, state, events) : []),
    (a, b) => a.length === b.length && a.every((event, i) => event.id === b[i]?.id),
  )
  return task("backupAddEndingReports", {
    needs: {},
    when: opened(sources),
    on: { due },
    every: "once",
    backoff: WRITE_BACKOFF,
    run: async ({ due }) => {
      for (const event of due) await notifications.record(event)
    },
  })
}

/** Records each claim reversal `claimReversals` names, on each change of what it reads. */
export function claimReversalReports(
  sources: ReadonlyStore<NotificationSources | undefined>,
  notifications: Notifications,
  now: () => number,
): Task {
  const due = derived(
    [sources, notifications.state, notifications.events] as const,
    (sources, state, events) => (sources ? claimReversals(sources.links, state, events) : []),
    (a, b) => a.length === b.length && a.every((hash, i) => hash === b[i]),
  )
  return task("claimReversalReports", {
    needs: {},
    when: opened(sources),
    on: { due },
    every: "once",
    backoff: WRITE_BACKOFF,
    run: async ({ due }) => {
      for (const txHash of due) {
        const event = {
          id: claimReversedId(txHash),
          at: now(),
          kind: "claimReversed" as const,
        }
        await notifications.record({ ...event, data: { txHash } })
      }
    },
  })
}

/**
 * The claims a reorg undid that the bell listed and has not yet reported reversed. A demote bumps
 * the link's epoch and clears `isClaimed`; a refund clears it too, so a refunded link is no reversal.
 */
export function claimReversals(
  links: readonly PaylinkRecord[],
  state: ReadonlyMap<string, NotificationState>,
  events: ReadonlyMap<string, NotificationEvent>,
): string[] {
  return links.flatMap((link) =>
    !!link.txHash &&
    !link.isClaimed &&
    !link.isRefunded &&
    !link.isMigrated &&
    (link.reorgEpoch ?? 0) > 0 &&
    state.has(claimedNotificationId(link.txHash)) &&
    !events.has(claimReversedId(link.txHash))
      ? [link.txHash]
      : [],
  )
}
