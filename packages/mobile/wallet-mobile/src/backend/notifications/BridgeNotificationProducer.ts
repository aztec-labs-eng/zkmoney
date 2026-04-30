import type { BridgeItem } from "../bridge/BridgeActivityFeed"
import type { DepositRecord } from "../deposits/DepositStore"
import type { WithdrawalRecord } from "../bridge/types"
import {
  AppNotificationStore,
  type AppNotificationSeverity,
  type BridgeNotificationTarget,
  type CreateAppNotificationInput,
} from "./AppNotificationStore"

export interface BridgeNotificationFeed {
  list(): BridgeItem[]
  onChanged(listener: (items: BridgeItem[]) => void): () => void
}

type TerminalBridgePhase = "done" | "failed"

function isTerminalBridgePhase(
  phase: DepositRecord["phase"] | WithdrawalRecord["phase"],
): phase is TerminalBridgePhase {
  return phase === "done" || phase === "failed"
}

function bridgeNotificationSourceId(item: BridgeItem, phase: TerminalBridgePhase): string {
  if (item.kind === "deposit") {
    return `bridge:deposit:${item.record.depositAddress.toLowerCase()}:${phase}`
  }
  return `bridge:withdrawal:${item.record.localId.toLowerCase()}:${phase}`
}

function notificationTimestamp(item: BridgeItem): number | undefined {
  return item.record.endTime
}

function amountLabel(record: DepositRecord | WithdrawalRecord): string {
  return `${record.amount} ${record.tokenSymbol}`
}

function targetForItem(item: BridgeItem): BridgeNotificationTarget {
  if (item.kind === "deposit") {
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

function titleForItem(item: BridgeItem, phase: TerminalBridgePhase): string {
  if (item.kind === "deposit") {
    return phase === "done" ? "Deposit complete" : "Deposit failed"
  }
  return phase === "done" ? "Withdrawal complete" : "Withdrawal failed"
}

function descriptionForItem(item: BridgeItem, phase: TerminalBridgePhase): string {
  if (phase === "done") {
    return item.kind === "deposit"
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

function inputForItem(item: BridgeItem, phase: TerminalBridgePhase): CreateAppNotificationInput {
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

export class BridgeNotificationProducer {
  private static instance: BridgeNotificationProducer | null = null
  private feed: BridgeNotificationFeed
  private notifications: AppNotificationStore
  private unsubscribe: (() => void) | null = null
  private baselineMs: number | null = null
  private processChain: Promise<void> = Promise.resolve()

  constructor(feed: BridgeNotificationFeed, notifications: AppNotificationStore) {
    this.feed = feed
    this.notifications = notifications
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

  start(): void {
    if (this.unsubscribe) return
    this.baselineMs = Date.now()
    this.unsubscribe = this.feed.onChanged((items) => {
      this.enqueue(items)
    })
    this.enqueue(this.feed.list())
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  async flush(): Promise<void> {
    await this.processChain
  }

  private enqueue(items: BridgeItem[]): void {
    this.processChain = this.processChain
      .catch(() => undefined)
      .then(() => this.process(items))
  }

  private async process(items: BridgeItem[]): Promise<void> {
    const baseline = this.baselineMs
    if (baseline == null) return

    for (const item of items) {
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
              item.kind === "deposit"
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
