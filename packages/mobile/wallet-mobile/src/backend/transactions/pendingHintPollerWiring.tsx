/**
 * Side-effect-only mount for `PendingReceiveHintPoller` and
 * `OutgoingBroadcastQueue`. Lifecycle mirrors `XmtpInboxReceiverDriverMount`
 * (start when context ready, stop on background, drain on active, restart
 * on account/network change). The queue + hint-store singletons survive
 * unmount so an enqueue from `usePaymentFlow` never lands on a stale
 * instance.
 *
 * Promotion path: the poller's `onPromoted` writes an
 * `AppNotificationStore.createIfAbsent` entry; `id`-keyed dedup means
 * the existing `TransferReceiveNotificationProducer` and this path
 * converge on a single notification.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  PendingReceiveHintPoller,
  TransactionStorage,
  TransferBroadcaster,
  TxLifecycleService,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  type IStorageAdapter,
  type ITokenTransferVerifier,
  type OutgoingBroadcastQueue,
  type PendingHintNodeLike,
  type PendingHintTxReceiptLike,
  type PendingReceiveHintRecord,
} from "@obsidion/front-core"

import { AppNotificationStore } from "../../platform/notifications/AppNotificationStore"
import { registerReceiveCatchUp } from "../receiveCatchUp"
import { TokenServiceVerifierAdapter } from "../xmtp/TokenServiceVerifierAdapter"
import { XmtpClientManager } from "../xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../xmtp/XmtpSenderAdapter"
import { getOrCreateHintStore } from "./sharedHintStore"
import { getOrCreateBroadcastQueue } from "./sharedBroadcastQueue"
import { logger } from "@obsidion/front-core"

interface Props {
  asyncStorage: IStorageAdapter
}

export function PendingHintPollerMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  const pollerRef = useRef<PendingReceiveHintPoller | null>(null)
  const queueRef = useRef<OutgoingBroadcastQueue | null>(null)

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress || !obsidionWallet) return

    let cancelled = false
    let appStateSub: { remove: () => void } | null = null
    let unregisterCatchUp: (() => void) | null = null

    const accountAddress = obsidionAccount.getAddress()?.toString()
    const networkId = rollupAddress
    if (!accountAddress) return

    void (async () => {
      try {
        const hintStore = await getOrCreateHintStore(asyncStorage)
        if (cancelled) return

        // Structural node adapter so front-core stays @aztec-free at runtime.
        const nodeAdapter: PendingHintNodeLike = {
          getTxReceipt: async (txHash: string): Promise<PendingHintTxReceiptLike> => {
            const { TxHash } = await import("@aztec/stdlib/tx")
            const receipt = await obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
            return {
              status: receipt.status as PendingHintTxReceiptLike["status"],
              blockNumber: receipt.blockNumber,
            }
          },
        }

        const verifier: ITokenTransferVerifier = new TokenServiceVerifierAdapter(
          tokenService,
          obsidionWallet,
        )

        // Module singleton so `usePaymentFlow` can peek without React ctx.
        const broadcaster = new TransferBroadcaster(
          createXmtpSenderAdapter(XmtpClientManager.getInstance()),
        )
        const queue = await getOrCreateBroadcastQueue({
          storage: asyncStorage,
          broadcaster,
          node: nodeAdapter,
        })
        queueRef.current = queue

        if (cancelled) return

        const transactionStorage = TransactionStorage.get(asyncStorage)
        const notificationStore = AppNotificationStore.get(asyncStorage)

        const onPromoted = (record: PendingReceiveHintRecord): void => {
          // Match `TransferReceiveNotificationProducer`'s id shape so
          // the two paths dedup via `createIfAbsent`.
          const id = `transfer:receive:${record.txHash.toLowerCase()}`
          const symbol = record.tokenSymbol?.trim() || "?"
          const description = `+${record.claims.amount} ${symbol} from ${record.senderTag}`
          void notificationStore
            .createIfAbsent({
              id,
              producer: "pendingHintPoller",
              domain: "transfer",
              sourceId: record.txHash.toLowerCase(),
              title: "Transfer received",
              description,
              timestampMs: record.receivedAt,
              systemIcon: "arrow.down.left",
              severity: "success",
              target: {
                type: "transfer.txDetail",
                txHash: record.txHash,
              },
            })
            .catch((err) => {
              logger.warn("[PendingHintPollerMount] notification create failed:", err)
            })
        }

        const poller = new PendingReceiveHintPoller({
          store: hintStore,
          node: nodeAdapter,
          verifier,
          transactionStore: {
            addIncomingTokenTransaction: (input) =>
              transactionStorage.addIncomingTokenTransaction(input),
          },
          onPromoted,
        })
        pollerRef.current = poller

        // Register both loops so `getCoordinationState(txHash)` can join
        // their records. Last-writer-wins, so context-change re-runs are safe.
        const lifecycle = TxLifecycleService.get()
        lifecycle.registerCoordinationLoop({
          id: "outgoing-broadcast",
          getRecordByTxHash: (txHash) => {
            const lower = txHash.toLowerCase()
            return (
              queue
                .listAll()
                .find((r) => r.txHash.toLowerCase() === lower) ?? null
            )
          },
        })
        lifecycle.registerCoordinationLoop({
          id: "pending-receive-hint",
          getRecordByTxHash: (txHash) => {
            const lower = txHash.toLowerCase()
            return (
              hintStore
                .listAll()
                .find((r) => r.txHash.toLowerCase() === lower) ?? null
            )
          },
        })

        await poller.start({ accountAddress, networkId })

        // Drain on startup — covers crashes mid-broadcast.
        await queue.drain(accountAddress, networkId).catch((err) => {
          logger.warn("[PendingHintPollerMount] initial drain failed:", err)
        })

        // The effect may have torn down while we awaited startup; bail before
        // registering so a stopped poller's closure never leaks into the
        // module-level registry.
        if (cancelled) return

        // Let pull-to-refresh flush the hint poller on demand (same effect as
        // a foreground transition): retry receives that deferred while the tx
        // block was unavailable, then drain any pending outgoing broadcasts.
        // order 1: runs after the driver (order 0) so a hint the driver just
        // wrote during this same pass is promoted without a second pull.
        unregisterCatchUp = registerReceiveCatchUp(async () => {
          await poller.tickNow()
          await queue.drain(accountAddress, networkId)
        }, 1)

        // Ignore `inactive` (Control Center, call banners — transient).
        appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
          if (cancelled) return
          if (status === "background") {
            poller.stop()
          } else if (status === "active") {
            void (async () => {
              try {
                await poller.start({ accountAddress, networkId })
                await poller.tickNow()
                await queue.drain(accountAddress, networkId)
              } catch (err) {
                logger.warn("[PendingHintPollerMount] resume failed:", err)
              }
            })()
          }
        })
      } catch (err) {
        logger.warn("[PendingHintPollerMount] start failed:", err)
      }
    })()

    return () => {
      cancelled = true
      appStateSub?.remove()
      unregisterCatchUp?.()
      pollerRef.current?.stop()
      pollerRef.current = null
      // queueRef intentionally NOT cleared — see `sharedBroadcastQueue.ts`.
    }
  }, [tokenService, obsidionAccount, rollupAddress, obsidionWallet, asyncStorage])

  return null
}
