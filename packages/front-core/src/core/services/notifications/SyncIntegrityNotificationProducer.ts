/**
 * SyncIntegrityNotificationProducer: one alert per synced chunk whose notes the wallet dropped
 * (`WalletSyncCoordinator` emits `syncIntegrity`). The id is keyed by the chunk's anchor, so a
 * chunk re-reconciled after a failed write mints nothing new. The target names the flagged
 * transfers; the app routes it to the recovery entry. A "Transfer received" entry already minted
 * for a flagged receive is dismissed: the funds it announces are not in the balance.
 */

import { globalEventEmitter, type SyncIntegrityEvent } from "../GlobalEventEmitter"
import {
  AppNotificationStore,
  type CreateAppNotificationInput,
  type SyncIntegrityNotificationTarget,
} from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { receiveNotificationId } from "./TransferReceiveNotificationProducer"
import { logger } from "src/utils/logger"

export const SYNC_INTEGRITY_PRODUCER_ID = "syncIntegrity"

export function syncIntegrityNotificationInput(
  detail: SyncIntegrityEvent,
  timestampMs: number,
): CreateAppNotificationInput {
  const target: SyncIntegrityNotificationTarget = {
    type: "sync.integrity",
    anchor: detail.anchor,
    txHashes: detail.txHashes,
  }
  return {
    id: `sync:integrity:${detail.anchor}`,
    producer: SYNC_INTEGRITY_PRODUCER_ID,
    domain: "sync",
    sourceId: String(detail.anchor),
    title: "Payment not received",
    description:
      "A payment's notes were rejected. Resync the wallet once the signing enclave is approved to recover them.",
    timestampMs,
    systemIcon: "exclamationmark.triangle",
    severity: "error",
    target,
  }
}

export interface SyncIntegrityNotificationProducerOptions {
  notificationStore: AppNotificationStore
  /** Test seam; defaults to `Date.now`. */
  now?: () => number
}

export class SyncIntegrityNotificationProducer implements NotificationProducer {
  readonly id = SYNC_INTEGRITY_PRODUCER_ID

  private static instance: SyncIntegrityNotificationProducer | null = null

  static getOrCreate(
    opts: SyncIntegrityNotificationProducerOptions,
  ): SyncIntegrityNotificationProducer {
    if (!SyncIntegrityNotificationProducer.instance) {
      SyncIntegrityNotificationProducer.instance = new SyncIntegrityNotificationProducer(opts)
    }
    return SyncIntegrityNotificationProducer.instance
  }

  static resetForTests(): void {
    SyncIntegrityNotificationProducer.instance?.stop()
    SyncIntegrityNotificationProducer.instance = null
  }

  private readonly opts: SyncIntegrityNotificationProducerOptions
  private readonly now: () => number
  private readonly handleDetail: (detail: SyncIntegrityEvent) => void
  private subscribed = false
  private processChain: Promise<void> = Promise.resolve()

  constructor(opts: SyncIntegrityNotificationProducerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
    // Stable reference so eventemitter3.off can remove by identity.
    this.handleDetail = (detail) => {
      const input = syncIntegrityNotificationInput(detail, this.now())
      this.processChain = this.processChain
        .catch(() => undefined)
        .then(async () => {
          try {
            await this.opts.notificationStore.createIfAbsent(input)
            for (const txHash of detail.txHashes) {
              await this.opts.notificationStore.dismiss(receiveNotificationId(txHash), this.now())
            }
          } catch (err) {
            logger.warn("[SyncIntegrityNotificationProducer] notification write failed:", err)
          }
        })
    }
  }

  start(): void {
    if (this.subscribed) return
    this.subscribed = true
    globalEventEmitter.onSyncIntegrity(this.handleDetail)
  }

  stop(): void {
    if (!this.subscribed) return
    this.subscribed = false
    globalEventEmitter.offSyncIntegrity(this.handleDetail)
  }

  async flush(): Promise<void> {
    await this.processChain
  }
}
