import {
  isBridgeActivityItem,
  type ActivityItem,
  type BridgeActivityItem,
  type DepositRecord,
  type SIPADepositRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { AppNotificationStore } from "./AppNotificationStore"
import type {
  AppNotificationSeverity,
  BridgeNotificationTarget,
  CreateAppNotificationInput,
} from "./AppNotificationStore"
import { SnapshotNotificationProducer } from "./NotificationProducer"
import type { NotificationFeed, NotificationProducer } from "./NotificationProducer"

export type BridgeNotificationFeed = NotificationFeed<ActivityItem>

type TerminalBridgePhase = "done" | "failed"

function isTerminalBridgePhase(
  phase: DepositRecord["phase"] | WithdrawalRecord["phase"] | SIPADepositRecord["phase"],
): phase is TerminalBridgePhase {
  return phase === "done" || phase === "failed"
}

/** Collapse a SIPA terminal phase onto the shared done/failed vocabulary. */
function sipaTerminalPhase(phase: SIPADepositRecord["phase"]): TerminalBridgePhase | null {
  if (phase === "claimed" || phase === "recovered") return "done"
  if (phase === "failed") return "failed"
  return null
}

/** The record's terminal phase in done/failed terms, or null when not terminal. */
function terminalPhaseForItem(item: BridgeActivityItem): TerminalBridgePhase | null {
  if (item.kind === "bridge.sipaDeposit") return sipaTerminalPhase(item.record.phase)
  return isTerminalBridgePhase(item.record.phase) ? item.record.phase : null
}

function bridgeNotificationSourceId(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.deposit") {
    return `bridge:deposit:${item.record.depositAddress.toLowerCase()}:${phase}`
  }
  if (item.kind === "bridge.sipaDeposit") {
    // A re-used SIPA claims more than once; key per inbox index so each
    // completed deposit notifies once.
    return `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:${
      item.record.inboxIndex ?? ""
    }:${phase}`
  }
  return `bridge:withdrawal:${item.record.localId.toLowerCase()}:${phase}`
}

function notificationTimestamp(item: BridgeActivityItem): number | undefined {
  return item.record.endTime
}

function amountLabel(record: DepositRecord | WithdrawalRecord | SIPADepositRecord): string {
  return `${record.amount} ${record.tokenSymbol}`
}

function targetForItem(item: BridgeActivityItem): BridgeNotificationTarget {
  if (item.kind === "bridge.deposit") {
    return {
      type: "bridge.txDetail",
      bridgeKind: "deposit",
      sourceId: item.record.depositAddress.toLowerCase(),
    }
  }
  if (item.kind === "bridge.sipaDeposit") {
    // Reuses the deposit target shape; the SIPA row is keyed by its address.
    return {
      type: "bridge.txDetail",
      bridgeKind: "deposit",
      sourceId: item.record.sipaAddress.toLowerCase(),
    }
  }
  return {
    type: "bridge.txDetail",
    bridgeKind: "withdrawal",
    sourceId: item.record.localId,
    l2TxHash: item.record.l2TxHash,
  }
}

function titleForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.sipaDeposit") {
    if (item.record.phase === "recovered") return "Deposit recovered"
    return phase === "done" ? "Deposit complete" : "Deposit failed"
  }
  if (item.kind === "bridge.deposit") {
    return phase === "done" ? "Deposit complete" : "Deposit failed"
  }
  return phase === "done" ? "Withdrawal complete" : "Withdrawal failed"
}

function descriptionForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (phase === "done") {
    if (item.kind === "bridge.sipaDeposit" && item.record.phase === "recovered") {
      return `${amountLabel(item.record)} returned to your wallet`
    }
    return item.kind === "bridge.withdrawal"
      ? `${amountLabel(item.record)} sent to L1`
      : `${amountLabel(item.record)} arrived`
  }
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
    systemIcon: iconForPhase(phase),
    severity: severityForPhase(phase),
    target: targetForItem(item),
  }
}

export class BridgeNotificationProducer implements NotificationProducer {
  private static instance: BridgeNotificationProducer | null = null
  private notifications: AppNotificationStore
  private runner: SnapshotNotificationProducer<ActivityItem>
  readonly id = "bridge"

  constructor(feed: BridgeNotificationFeed, notifications: AppNotificationStore) {
    this.notifications = notifications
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
  ): BridgeNotificationProducer {
    if (!BridgeNotificationProducer.instance) {
      if (!feed || !notifications) {
        throw new Error(
          "First call to BridgeNotificationProducer.get() requires feed and notification store",
        )
      }
      BridgeNotificationProducer.instance = new BridgeNotificationProducer(feed, notifications)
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

  private async process(items: ActivityItem[], baseline: number): Promise<void> {
    for (const item of items.filter(isBridgeActivityItem)) {
      const phase = terminalPhaseForItem(item)
      if (!phase) continue

      const endTime = notificationTimestamp(item)
      if (endTime == null) {
        console.warn("[BridgeNotificationProducer] terminal bridge record missing endTime:", {
          kind: item.kind,
          phase,
          id:
            item.kind === "bridge.deposit"
              ? item.record.depositAddress
              : item.kind === "bridge.sipaDeposit"
              ? item.record.sipaAddress
              : item.record.localId,
        })
        continue
      }
      if (endTime < baseline) continue

      try {
        await this.notifications.createIfAbsent(inputForItem(item, phase))
      } catch (err) {
        console.warn("[BridgeNotificationProducer] failed to create notification:", err)
      }
    }
  }
}
