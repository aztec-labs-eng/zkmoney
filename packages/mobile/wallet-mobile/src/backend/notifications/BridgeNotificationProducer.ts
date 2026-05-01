import type { ActivityItem, BridgeActivityItem } from "../bridge/BridgeActivityFeed"
import { isBridgeActivityItem } from "../bridge/BridgeActivityFeed"
import type { DepositRecord } from "../deposits/DepositStore"
import type { WithdrawalRecord } from "../bridge/types"
import {
  AppNotificationStore,
} from "./AppNotificationStore"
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
  phase: DepositRecord["phase"] | WithdrawalRecord["phase"],
): phase is TerminalBridgePhase {
  return phase === "done" || phase === "failed"
}

function bridgeNotificationSourceId(
  item: BridgeActivityItem,
  phase: TerminalBridgePhase,
): string {
  if (item.kind === "bridge.deposit") {
    return `bridge:deposit:${item.record.depositAddress.toLowerCase()}:${phase}`
  }
  return `bridge:withdrawal:${item.record.localId.toLowerCase()}:${phase}`
}

function notificationTimestamp(item: BridgeActivityItem): number | undefined {
  return item.record.endTime
}

function amountLabel(record: DepositRecord | WithdrawalRecord): string {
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
  return {
    type: "bridge.txDetail",
    bridgeKind: "withdrawal",
    sourceId: item.record.localId,
    l2TxHash: item.record.l2TxHash,
  }
}

function titleForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.deposit") {
    return phase === "done" ? "Deposit complete" : "Deposit failed"
  }
  return phase === "done" ? "Withdrawal complete" : "Withdrawal failed"
}

function descriptionForItem(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (phase === "done") {
    return item.kind === "bridge.deposit"
      ? `${amountLabel(item.record)} arrived`
      : `${amountLabel(item.record)} sent to L1`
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
      const phase = item.record.phase
      if (!isTerminalBridgePhase(phase)) continue

      const endTime = notificationTimestamp(item)
      if (endTime == null) {
        console.warn(
          "[BridgeNotificationProducer] terminal bridge record missing endTime:",
          {
            kind: item.kind,
            phase,
            id:
              item.kind === "bridge.deposit"
                ? item.record.depositAddress
                : item.record.localId,
          },
        )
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
