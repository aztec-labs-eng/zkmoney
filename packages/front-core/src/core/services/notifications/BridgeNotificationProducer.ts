import {
  isBridgeActivityItem,
  withdrawalAmounts,
  type ActivityItem,
  type BridgeActivityItem,
  type WithdrawalRecord,
} from "../bridge"
import { depositAmounts } from "../deposits/depositAmounts"
import type { SIPADepositPhase, WithdrawalPhase } from "@obsidion/core/types"
import { isUnfundedSipaDeposit, type SIPADepositRecord } from "../deposits/SIPADepositStore"
import { AppNotificationStore } from "./AppNotificationStore"
import type {
  AppNotificationSeverity,
  BridgeNotificationTarget,
  CreateAppNotificationInput,
} from "./AppNotificationStore"
import { SnapshotNotificationProducer } from "./NotificationProducer"
import type { NotificationFeed, NotificationProducer } from "./NotificationProducer"
import { logger } from "src/utils/logger"
import { AMOUNT_MAX_DECIMALS } from "src/utils/validate"
import { formatUnits, parseUnits } from "viem"

export type BridgeNotificationFeed = NotificationFeed<ActivityItem>

type TerminalBridgePhase = "done" | "failed"

/** Collapse a SIPA terminal phase onto the shared done/failed vocabulary. */
function sipaTerminalPhase(phase: SIPADepositRecord["phase"]): TerminalBridgePhase | null {
  if (phase === "claimed" || phase === "recovered") return "done"
  if (phase === "failed") return "failed"
  return null
}

/**
 * A withdrawal is terminal only at `done` (L1 payout observed), `recovered` (a swap's DAI
 * returned by the user) or `failed` (pre-mine local error). A post-mine `delayed` presentation is
 * DERIVED from a non-terminal phase, so it returns null here — no notification fires for it (a
 * false "Withdrawal failed" push on safe on-chain funds is a worse trust hit than a quiet in-app
 * delay). `recoverable` is parked on the user like a SIPA's, and stays quiet the same way.
 */
function withdrawalTerminalPhase(phase: WithdrawalRecord["phase"]): TerminalBridgePhase | null {
  if (phase === "recovered") return "done"
  return phase === "done" || phase === "failed" ? phase : null
}

/** The record's terminal phase in done/failed terms, or null when not terminal. */
function terminalPhaseForItem(item: BridgeActivityItem): TerminalBridgePhase | null {
  if (item.kind === "bridge.withdrawal") return withdrawalTerminalPhase(item.record.phase)
  return sipaTerminalPhase(item.record.phase)
}

/**
 * What the user is waiting on, per non-terminal phase. A phase absent from these maps has nothing in
 * flight — the deposit has not been funded yet (`resolved`), or it is parked waiting on the user
 * (`recoverable`), and a spinner would claim progress that is not happening. Kept short: the row
 * ellipsizes past roughly thirty characters including the amount.
 */
const SIPA_INFLIGHT: Partial<Record<SIPADepositPhase, string>> = {
  funding: "Awaiting transfer",
  funded: "Transfer received",
  broadcast: "Deposit detected",
  sweeping: "Moving into the pool",
  pendingClaim: "Crediting balance",
}

const WITHDRAWAL_INFLIGHT: Partial<Record<WithdrawalPhase, string>> = {
  submitting: "Proving privately",
  l2_mined: "Confirming on Aztec",
  awaiting_proven: "Waiting for proof",
  finalizing_l1: "Releasing on L1",
  swapping: "Swapping on L1",
}

function inflightLabel(item: BridgeActivityItem): string | undefined {
  if (item.kind === "bridge.withdrawal") {
    const { record } = item
    if (record.phase === "submitting" && record.dispatchUnconfirmed) return "Not confirmed"
    return WITHDRAWAL_INFLIGHT[record.phase]
  }
  return isUnfundedSipaDeposit(item.record) ? undefined : SIPA_INFLIGHT[item.record.phase]
}

/**
 * Id of the live row for a record. Distinct from the terminal id (which is keyed per completed
 * deposit) so the two never collide: the live row is dismissed as the terminal one is created.
 */
function inflightSourceId(item: BridgeActivityItem): string {
  return item.kind === "bridge.withdrawal"
    ? `bridge:withdrawal:${item.record.localId.toLowerCase()}:inflight`
    : `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:inflight`
}

function inflightInput(item: BridgeActivityItem, label: string): CreateAppNotificationInput {
  const id = inflightSourceId(item)
  const withdrawal = item.kind === "bridge.withdrawal"
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: withdrawal
      ? item.record.source === "paylink"
        ? "Paylink withdrawal in progress"
        : "Withdrawal in progress"
      : "Deposit in progress",
    description: `${amountLabel(item)} · ${label}`,
    timestampMs: item.record.startTime,
    systemIcon: withdrawal ? "arrow.up.right" : "arrow.down.left",
    severity: "info",
    pending: true,
    target: liveTargetForItem(item),
  }
}

/** A balance withdrawal's live row carries its operation id; a link cash-out runs outside the runner. */
function liveTargetForItem(item: BridgeActivityItem): BridgeNotificationTarget {
  if (item.kind !== "bridge.withdrawal") return targetForItem(item)
  const { localId, l2TxHash, operationId, source } = item.record
  return {
    type: "bridge.txDetail",
    bridgeKind: "withdrawal",
    sourceId: localId,
    l2TxHash,
    ...(operationId && source !== "paylink" ? { operationId } : {}),
  }
}

function isCancelledWithdrawal(item: BridgeActivityItem): boolean {
  return item.kind === "bridge.withdrawal" && item.record.cancelReason !== undefined
}

function bridgeNotificationSourceId(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.withdrawal") {
    return `bridge:withdrawal:${item.record.localId.toLowerCase()}:${phase}`
  }
  // A re-used SIPA claims more than once; key per inbox index so each
  // completed deposit notifies once.
  return `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:${
    item.record.inboxIndex ?? ""
  }:${phase}`
}

function notificationTimestamp(item: BridgeActivityItem): number | undefined {
  return item.record.endTime
}

/**
 * The figure the push names. A withdrawal names the burn, the same figure its activity row carries;
 * a deposit names what credits the balance once the fee has come off. A recovered deposit is the
 * exception, since `recoverERC20` returns the whole balance and no fee was ever taken.
 */
function amountLabel(item: BridgeActivityItem): string {
  const amount =
    item.kind === "bridge.withdrawal"
      ? item.record.amount
      : item.record.phase === "recovered"
      ? depositAmounts(item.record).grossDisplay
      : depositAmounts(item.record).netDisplay
  // At cents like the activity row; a sweep is stamped at the pool token's full precision.
  const cents = formatUnits(parseUnits(amount, AMOUNT_MAX_DECIMALS), AMOUNT_MAX_DECIMALS)
  return `${cents} ${item.record.tokenSymbol}`
}

function targetForItem(item: BridgeActivityItem): BridgeNotificationTarget {
  if (item.kind === "bridge.withdrawal") {
    return {
      type: "bridge.txDetail",
      bridgeKind: "withdrawal",
      sourceId: item.record.localId,
      l2TxHash: item.record.l2TxHash,
    }
  }
  // Reuses the deposit target shape; the SIPA row is keyed by its address.
  return {
    type: "bridge.txDetail",
    bridgeKind: "deposit",
    sourceId: item.record.sipaAddress.toLowerCase(),
  }
}

function titleForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.withdrawal") {
    const what = item.record.source === "paylink" ? "Paylink withdrawal" : "Withdrawal"
    if (item.record.phase === "recovered") return `${what} recovered`
    if (phase === "failed" && isCancelledWithdrawal(item)) return `${what} cancelled`
    return phase === "done" ? `${what} complete` : `${what} failed`
  }
  if (item.record.phase === "recovered") return "Deposit recovered"
  return phase === "done" ? "Deposit complete" : "Deposit failed"
}

function descriptionForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (phase === "done") {
    const amountDisplay = amountLabel(item)
    if (item.record.phase === "recovered") {
      return `${amountDisplay} returned to your wallet`
    }
    return item.kind === "bridge.withdrawal"
      ? `${amountDisplay} sent to L1`
      : `${amountDisplay} arrived`
  }
  if (isCancelledWithdrawal(item)) return `${amountLabel(item)} · Nothing was sent`
  return item.record.error ?? "Tap to view details"
}

function iconForPhase(phase: TerminalBridgePhase): string {
  return phase === "done" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"
}

function severityForPhase(phase: TerminalBridgePhase): AppNotificationSeverity {
  return phase === "done" ? "success" : "error"
}

function inputForItem(
  item: BridgeActivityItem,
  phase: TerminalBridgePhase,
): CreateAppNotificationInput {
  const id = bridgeNotificationSourceId(item, phase)
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: titleForItem(item, phase),
    description: descriptionForItem(item, phase),
    timestampMs: notificationTimestamp(item)!,
    systemIcon: isCancelledWithdrawal(item) ? "arrow.up.right" : iconForPhase(phase),
    severity: isCancelledWithdrawal(item) ? "info" : severityForPhase(phase),
    target: targetForItem(item),
  }
}

export interface BridgeNotificationOptions {
  /**
   * Also mint a live row per in-flight record, retired when it settles. Opt-in: a retired row is
   * dismissed rather than deleted, so a client whose list does not filter `dismissedAt` (mobile's
   * `useHomeAppNotifications`) would keep it forever beside the completion row.
   */
  liveRows?: boolean
}

export class BridgeNotificationProducer implements NotificationProducer {
  private static instance: BridgeNotificationProducer | null = null
  private notifications: AppNotificationStore
  private runner: SnapshotNotificationProducer<ActivityItem>
  private liveRows: boolean
  private hasSeenBridgeItems = false
  readonly id = "bridge"

  constructor(
    feed: BridgeNotificationFeed,
    notifications: AppNotificationStore,
    options: BridgeNotificationOptions = {},
  ) {
    this.notifications = notifications
    this.liveRows = options.liveRows ?? false
    this.runner = new SnapshotNotificationProducer<ActivityItem>({
      id: this.id,
      feed,
      label: "BridgeNotificationProducer",
      process: (items, baselineMs) => this.process(items, baselineMs),
    })
  }

  static get(
    feed?: BridgeNotificationFeed,
    notifications?: AppNotificationStore,
    options?: BridgeNotificationOptions,
  ): BridgeNotificationProducer {
    if (!BridgeNotificationProducer.instance) {
      if (!feed || !notifications) {
        throw new Error(
          "First call to BridgeNotificationProducer.get() requires feed and notification store",
        )
      }
      BridgeNotificationProducer.instance = new BridgeNotificationProducer(
        feed,
        notifications,
        options,
      )
    }
    return BridgeNotificationProducer.instance
  }

  static resetForTests(): void {
    BridgeNotificationProducer.instance?.stop()
    BridgeNotificationProducer.instance = null
  }

  start(): void {
    this.runner.start()
  }

  stop(): void {
    this.runner.stop()
  }

  async flush(): Promise<void> {
    await this.runner.flush()
  }

  /**
   * Live rows for everything still in flight, and a dismiss for every live row that no longer is.
   * The survivor set is read back off the store rather than tracked in memory, so a row left behind
   * by a previous page load is retired too.
   */
  private async syncLiveRows(items: BridgeActivityItem[]): Promise<void> {
    // Preserve restored rows during initial loading. Once records have appeared, an empty
    // snapshot means the last record was removed (for example, a cancelled withdrawal).
    if (items.length) this.hasSeenBridgeItems = true
    if (!this.hasSeenBridgeItems) return
    await this.notifications.load()
    const stillFlying = new Set<string>()
    for (const item of items) {
      const label = inflightLabel(item)
      if (!label) continue
      // No baseline gate: a deposit that started before this session is still worth a live row.
      stillFlying.add(inflightSourceId(item))
      try {
        await this.notifications.upsert(inflightInput(item, label))
      } catch (err) {
        logger.warn("[BridgeNotificationProducer] failed to update in-flight notification:", err)
      }
    }
    for (const entry of this.notifications.list()) {
      if (entry.producer !== "bridge" || !entry.pending || stillFlying.has(entry.id)) continue
      await this.notifications.dismiss(entry.id).catch(() => {})
    }
  }

  private async process(items: ActivityItem[], baseline: number): Promise<void> {
    const bridgeItems = items.filter(isBridgeActivityItem)
    if (this.liveRows) await this.syncLiveRows(bridgeItems)

    for (const item of bridgeItems) {
      const phase = terminalPhaseForItem(item)
      if (!phase) continue

      const endTime = notificationTimestamp(item)
      if (endTime == null) {
        logger.warn("[BridgeNotificationProducer] terminal bridge record missing endTime:", {
          kind: item.kind,
          phase,
          id: item.kind === "bridge.withdrawal" ? item.record.localId : item.record.sipaAddress,
        })
        continue
      }
      if (endTime < baseline) continue

      try {
        await this.notifications.createIfAbsent(inputForItem(item, phase))
      } catch (err) {
        logger.warn("[BridgeNotificationProducer] failed to create notification:", err)
      }
    }
  }
}
