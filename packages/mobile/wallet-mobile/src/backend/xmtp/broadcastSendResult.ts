import type {
  BroadcastInput,
  BroadcastStatus,
  OutgoingBroadcastQueue,
  TransferBroadcaster,
} from "@obsidion/front-core"
import { logger as defaultLogger } from "@obsidion/front-core"

/**
 * Resolved payload from `tokenService.sendToken(...).txPromise`. The public
 * `TokenTransactionResult` type narrows this to `BaseTransactionResult`,
 * but the runtime value from `TokenService.sendToken` carries `amount`
 * too. We re-widen at the call-site boundary so the broadcast helper can
 * read it without depending on a cross-package type change.
 *
 * Under codec 2.0 there is no offchain envelope on the wire — the
 * recipient discovers the on-chain `TransferEvent` via PXE sync. The
 * broadcaster ships the `txHash` instead, sourced directly from
 * `sendToken().txHash`.
 */
export type SendTokenResolvedPayload = {
  txHash: string
  amount: bigint
}

export interface BroadcastSendResultArgs {
  broadcaster: Pick<TransferBroadcaster, "broadcast">
  senderTag: string
  recipientXmtpAddress: string | null | undefined
  sendResolved: SendTokenResolvedPayload
  token: BroadcastInput["token"]
  networkId: string
  memo?: string
  logger?: Pick<Console, "log" | "warn">
  /**
   * Optional durable retry queue. When supplied with `accountAddress`,
   * the broadcast is enqueued + drained so failures retry on the next
   * foreground resume. Falls back to fire-and-forget `broadcaster.broadcast`.
   */
  queue?: OutgoingBroadcastQueue
  /** Required when `queue` is supplied. */
  accountAddress?: string
}

/**
 * Fire-and-forget bridge from `usePaymentFlow`'s post-`sendToken` block
 * to `TransferBroadcaster.broadcast`. Builds the `BroadcastInput`, kicks
 * off the broadcast, and logs the outcome. Synchronous to the caller —
 * the promise chain runs on a later microtask so it never blocks the
 * success-screen render.
 *
 * Returns void by design: the broadcaster never throws, the on-chain
 * event is the source of truth, and the recipient's PXE scan still
 * delivers the encrypted event if XMTP misses.
 */
export function broadcastSendResult(args: BroadcastSendResultArgs): void {
  const {
    broadcaster,
    senderTag,
    recipientXmtpAddress,
    sendResolved,
    token,
    networkId,
    memo,
    queue,
    accountAddress,
    logger = defaultLogger,
  } = args

  const txHash = sendResolved.txHash

  // The XMTP codec's Zod schema rejects an empty `senderTag` (`min(1)`),
  // which would surface as a `failed` status with an opaque ZodError.
  // Short-circuit locally with a clear log line so the operator sees a
  // single "skipped" reason and the on-chain transfer is still the
  // source of truth.
  if (!senderTag || senderTag.length === 0) {
    logger.log("[XmtpBroadcast] skipped", { txHash, reason: "no-sender-tag" })
    return
  }

  const input: BroadcastInput = {
    recipientXmtpAddress: recipientXmtpAddress ?? null,
    senderTag,
    token,
    amountAtomic: sendResolved.amount.toString(),
    networkId,
    memo,
    txHash,
  }

  logger.log("[XmtpBroadcast] starting", {
    txHash,
    senderTag,
    recipientXmtpAddress: recipientXmtpAddress ?? null,
    amountAtomic: input.amountAtomic,
    tokenSymbol: token.symbol,
    networkId,
    queued: !!queue && !!accountAddress,
  })

  // Durable path: enqueue then drain. Failed attempts persist for
  // retry on the next foreground resume.
  if (queue && accountAddress) {
    void (async () => {
      try {
        await queue.enqueue(input, { accountAddress, networkId, txHash })
        const result = await queue.drain(accountAddress, networkId)
        logger.log("[XmtpBroadcast] queued drain", { txHash, ...result })
      } catch (err) {
        logger.warn("[XmtpBroadcast] queue enqueue/drain threw:", err)
      }
    })()
    return
  }

  // Fire-and-forget fallback when the queue isn't constructed yet.
  broadcaster
    .broadcast(input)
    .then((status: BroadcastStatus) => {
      if (status.status === "sent") {
        logger.log("[XmtpBroadcast] sent", { txHash, messageId: status.messageId })
      } else if (status.status === "skipped") {
        logger.log("[XmtpBroadcast] skipped", { txHash, reason: status.reason })
      } else {
        logger.warn("[XmtpBroadcast] failed", {
          txHash,
          reason: status.reason,
          cause: status.cause,
        })
      }
    })
    .catch((err) => {
      logger.warn("[XmtpBroadcast] unexpected throw:", err)
    })
}
