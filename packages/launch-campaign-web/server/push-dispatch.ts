// The concrete delivery/dispatch wiring around server/push.ts: the web-push sender, the SQS
// queue client, and the two broadcast paths (enqueue for staging/production, direct-and-blocking
// for dev) plus the worker's batch processing. Kept out of push.ts so the deployed function
// (which only subscribes users) never bundles web-push or the SQS SDK.

import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageBatchCommand,
  SQSClient,
} from "@aws-sdk/client-sqs"
import webpush from "web-push"
import type { Db } from "./db"
import type { PushEnv } from "./env"
import { debugLog } from "./log"
import {
  deliverNotification,
  PUSH_TTL_SECONDS,
  setNotificationMessageId,
  type PushSender,
} from "./push"

/** web-push with per-call VAPID details (no module-global state). */
export function createWebPushSender(env: PushEnv): PushSender {
  const { vapidPublicKey, vapidPrivateKey, vapidSubject } = env
  if (!vapidPublicKey || !vapidPrivateKey) {
    throw new Error("VAPID keys are not configured (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)")
  }
  return {
    async send(sub, payload) {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          expirationTime: sub.expirationTime,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        payload,
        {
          TTL: PUSH_TTL_SECONDS,
          vapidDetails: {
            subject: vapidSubject,
            publicKey: vapidPublicKey,
            privateKey: vapidPrivateKey,
          },
        },
      )
    },
  }
}

export interface PushQueue {
  /** Returns notificationId -> SQS message id for every accepted entry. */
  enqueue(entries: { notificationId: string }[]): Promise<Map<string, string>>
  receive(max: number, waitSeconds: number): Promise<{ receiptHandle: string; notificationId: string }[]>
  delete(receiptHandle: string): Promise<void>
}

export function createSqsPushQueue(env: PushEnv): PushQueue {
  const queueUrl = env.sqsQueueUrl
  if (!queueUrl) throw new Error("PUSH_SQS_QUEUE_URL is not configured")
  const client = new SQSClient({
    region: env.sqsRegion,
    credentials:
      env.sqsAccessKeyId && env.sqsSecretAccessKey
        ? { accessKeyId: env.sqsAccessKeyId, secretAccessKey: env.sqsSecretAccessKey }
        : undefined,
  })
  return {
    async enqueue(entries) {
      const messageIds = new Map<string, string>()
      for (let offset = 0; offset < entries.length; offset += 10) {
        const chunk = entries.slice(offset, offset + 10)
        const res = await client.send(
          new SendMessageBatchCommand({
            QueueUrl: queueUrl,
            Entries: chunk.map((entry, i) => ({
              Id: `m${offset + i}`,
              MessageBody: JSON.stringify({ notificationId: entry.notificationId }),
            })),
          }),
        )
        for (const ok of res.Successful ?? []) {
          const index = Number(ok.Id!.slice(1))
          if (ok.MessageId) messageIds.set(entries[index].notificationId, ok.MessageId)
        }
        if (res.Failed && res.Failed.length > 0) {
          throw new Error(
            `SQS rejected ${res.Failed.length} of ${chunk.length} messages: ${res.Failed[0]?.Message ?? "unknown"}`,
          )
        }
      }
      return messageIds
    },
    async receive(max, waitSeconds) {
      const res = await client.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: max,
          WaitTimeSeconds: waitSeconds,
        }),
      )
      return (res.Messages ?? []).flatMap((message) => {
        try {
          const { notificationId } = JSON.parse(message.Body ?? "") as { notificationId?: unknown }
          return typeof notificationId === "string" && message.ReceiptHandle
            ? [{ receiptHandle: message.ReceiptHandle, notificationId }]
            : []
        } catch {
          return []
        }
      })
    },
    async delete(receiptHandle) {
      await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: receiptHandle }))
    },
  }
}

export interface BroadcastTotals {
  queued: number
  sent: number
  failed: number
  skipped: number
  retry: number
}

export interface DispatchDeps {
  sender?: PushSender
  queue?: PushQueue
}

/**
 * Dispatches recorded notifications: enqueues to SQS when a queue is configured (staging /
 * production, or dev with the env set), else delivers directly and blocks until done (dev).
 */
export async function dispatchNotifications(
  db: Db,
  env: PushEnv,
  notificationIds: string[],
  deps: DispatchDeps = {},
): Promise<BroadcastTotals> {
  const totals: BroadcastTotals = { queued: 0, sent: 0, failed: 0, skipped: 0, retry: 0 }
  const queue = deps.queue ?? (env.sqsQueueUrl ? createSqsPushQueue(env) : null)
  if (queue) {
    const messageIds = await queue.enqueue(
      notificationIds.map((notificationId) => ({ notificationId })),
    )
    for (const [notificationId, messageId] of messageIds) {
      await setNotificationMessageId(db, notificationId, messageId)
    }
    totals.queued = messageIds.size
    debugLog("enqueued %d push notifications to SQS", messageIds.size)
    return totals
  }
  const sender = deps.sender ?? createWebPushSender(env)
  for (const id of notificationIds) {
    totals[await deliverNotification(db, sender, id)]++
  }
  return totals
}

/**
 * One receive pass for the dev drain CLI: fetch a batch, deliver each, delete every settled
 * message. Transient failures keep their message (redelivered after the visibility timeout; the
 * DLQ redrive caps the attempts). Returns the number of messages received.
 */
export async function processQueueOnce(
  db: Db,
  env: PushEnv,
  deps: DispatchDeps = {},
  waitSeconds = 20,
): Promise<number> {
  const queue = deps.queue ?? createSqsPushQueue(env)
  const sender = deps.sender ?? createWebPushSender(env)
  const messages = await queue.receive(10, waitSeconds)
  for (const message of messages) {
    const outcome = await deliverNotification(db, sender, message.notificationId)
    if (outcome !== "retry") await queue.delete(message.receiptHandle)
  }
  return messages.length
}

export interface SqsRecordLike {
  messageId: string
  body: string
}

/**
 * Batch processing in the shape Lambda's SQS event source mapping expects
 * (ReportBatchItemFailures): only transient outcomes report their message id back for
 * redelivery; sent, permanently failed, already-sent duplicates, and malformed bodies all count
 * as settled, so Lambda deletes them.
 */
export async function processSqsRecords(
  db: Db,
  sender: PushSender,
  records: SqsRecordLike[],
): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const batchItemFailures: { itemIdentifier: string }[] = []
  for (const record of records) {
    let notificationId: string | null = null
    try {
      const parsed = JSON.parse(record.body) as { notificationId?: unknown }
      if (typeof parsed.notificationId === "string") notificationId = parsed.notificationId
    } catch {
      // fall through to the malformed drop below
    }
    if (!notificationId) {
      debugLog("push queue message %s malformed, dropping", record.messageId)
      continue
    }
    const outcome = await deliverNotification(db, sender, notificationId)
    if (outcome === "retry") batchItemFailures.push({ itemIdentifier: record.messageId })
  }
  return { batchItemFailures }
}
