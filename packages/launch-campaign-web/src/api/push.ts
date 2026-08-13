// Web push: subscriptions captured by the notifications modal's Enable button, and notifications
// recorded one row per (user, subscription) then delivered either directly (dev: block until
// done) or through SQS (staging/production: the broadcast enqueues, the worker delivers).
// Delivery is idempotent per notification row, so SQS's at-least-once redelivery is safe.
// Pure domain module: no h3/auth imports, and no web-push/SQS imports either (senders are
// injected; the concrete ones live in push-dispatch.ts so the deployed function bundle only
// carries them if it uses them).

import { randomUUID } from "node:crypto"
import { dbAll, dbGet, dbRun, type Db } from "./db"
import { debugLog } from "./log"

export const PUSH_TTL_SECONDS = 3600

export interface PushSubscriptionInput {
  endpoint: string
  expirationTime?: number | null
  keys: { p256dh: string; auth: string }
}

/** Shape check for a browser PushSubscription.toJSON() (per the web-push-api reference). */
export function isValidSubscription(body: unknown): body is PushSubscriptionInput {
  if (typeof body !== "object" || body === null) return false
  const sub = body as Record<string, unknown>
  if (typeof sub.endpoint !== "string") return false
  try {
    if (new URL(sub.endpoint).protocol !== "https:") return false
  } catch {
    return false
  }
  if (
    sub.expirationTime !== undefined &&
    sub.expirationTime !== null &&
    typeof sub.expirationTime !== "number"
  ) {
    return false
  }
  const keys = sub.keys as Record<string, unknown> | undefined
  return (
    typeof keys === "object" &&
    keys !== null &&
    typeof keys.p256dh === "string" &&
    keys.p256dh.length > 0 &&
    typeof keys.auth === "string" &&
    keys.auth.length > 0
  )
}

export interface PushSubscriptionRow {
  id: string
  userId: string
  endpoint: string
  p256dh: string
  auth: string
  expirationTime: number | null
}

const SELECT_SUBSCRIPTION = `select "id", "user_id" as "userId", "endpoint", "p256dh", "auth", "expiration_time" as "expirationTime" from "push_subscription"`

/** Upsert by endpoint: re-subscribing (or a browser profile switching accounts) updates the
 * existing row in place, keys and owner included. */
export async function savePushSubscription(
  db: Db,
  userId: string,
  sub: PushSubscriptionInput,
  userAgent: string | null,
): Promise<void> {
  const now = new Date().toISOString()
  await dbRun(
    db,
    `insert into "push_subscription" ("id", "user_id", "endpoint", "p256dh", "auth", "expiration_time", "user_agent", "created_at", "updated_at")
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict ("endpoint") do update set
       "user_id" = excluded."user_id",
       "p256dh" = excluded."p256dh",
       "auth" = excluded."auth",
       "expiration_time" = excluded."expiration_time",
       "user_agent" = excluded."user_agent",
       "updated_at" = excluded."updated_at"`,
    [
      randomUUID(),
      userId,
      sub.endpoint,
      sub.keys.p256dh,
      sub.keys.auth,
      sub.expirationTime ?? null,
      userAgent,
      now,
      now,
    ],
  )
}

export async function deletePushSubscription(db: Db, id: string): Promise<void> {
  await dbRun(db, `delete from "push_subscription" where "id" = ?`, [id])
}

export async function listSubscriptionsForUsers(
  db: Db,
  userIds: string[],
): Promise<PushSubscriptionRow[]> {
  if (userIds.length === 0) return []
  const placeholders = userIds.map(() => "?").join(", ")
  return dbAll<PushSubscriptionRow>(
    db,
    `${SELECT_SUBSCRIPTION} where "user_id" in (${placeholders}) order by "created_at"`,
    userIds,
  )
}

/** Users matched by id or by handle/tag ("@alice", "alice", "alice.zk.money" all resolve). */
export async function resolveUsers(
  db: Db,
  selector: { ids?: string[]; handles?: string[] },
): Promise<{ id: string; handle: string | null }[]> {
  const byId = selector.ids ?? []
  const byHandle = (selector.handles ?? []).map((h) =>
    h
      .replace(/^@/, "")
      .replace(/\.zk\.money$/i, "")
      .toLowerCase(),
  )
  const clauses: string[] = []
  const params: string[] = []
  if (byId.length > 0) {
    clauses.push(`"id" in (${byId.map(() => "?").join(", ")})`)
    params.push(...byId)
  }
  if (byHandle.length > 0) {
    clauses.push(`lower("handle") in (${byHandle.map(() => "?").join(", ")})`)
    params.push(...byHandle)
  }
  if (clauses.length === 0) return []
  return dbAll<{ id: string; handle: string | null }>(
    db,
    `select "id", "handle" from "user" where ${clauses.join(" or ")}`,
    params,
  )
}

export interface PushMessage {
  title: string
  body?: string
  url?: string
  tag?: string
}

export type NotificationStatus = "queued" | "sent" | "failed"

/** One recorded notification per target subscription; returns the new row ids. */
export async function createNotifications(
  db: Db,
  targets: PushSubscriptionRow[],
  message: PushMessage,
): Promise<string[]> {
  const ids: string[] = []
  for (const target of targets) {
    const id = randomUUID()
    await dbRun(
      db,
      `insert into "push_notification" ("id", "user_id", "subscription_id", "title", "body", "url", "status", "created_at")
       values (?, ?, ?, ?, ?, ?, 'queued', ?)`,
      [
        id,
        target.userId,
        target.id,
        message.title,
        message.body ?? null,
        message.url ?? null,
        new Date().toISOString(),
      ],
    )
    ids.push(id)
  }
  return ids
}

interface DeliverableRow {
  id: string
  status: NotificationStatus
  title: string
  body: string | null
  url: string | null
  subscriptionId: string | null
  endpoint: string | null
  p256dh: string | null
  auth: string | null
  expirationTime: number | null
}

/** Sends one payload to one subscription; throws with {statusCode} on push-service rejection. */
export interface PushSender {
  send(
    sub: { endpoint: string; p256dh: string; auth: string; expirationTime: number | null },
    payload: string,
  ): Promise<void>
}

export type DeliveryOutcome = "sent" | "skipped" | "failed" | "retry"

/**
 * Delivers one recorded notification and settles its row. Outcomes: already-sent rows are
 * skipped (SQS redelivery), 404/410 prunes the dead subscription and fails the row, other 4xx
 * fails the row, and 5xx/429/network answers "retry" WITHOUT settling the row so an SQS
 * redelivery (or a re-run of the direct broadcast) can try again.
 */
export async function deliverNotification(
  db: Db,
  sender: PushSender,
  notificationId: string,
): Promise<DeliveryOutcome> {
  const row = await dbGet<DeliverableRow>(
    db,
    `select n."id", n."status", n."title", n."body", n."url",
            n."subscription_id" as "subscriptionId", s."endpoint", s."p256dh", s."auth",
            s."expiration_time" as "expirationTime"
     from "push_notification" n
     left join "push_subscription" s on s."id" = n."subscription_id"
     where n."id" = ?`,
    [notificationId],
  )
  if (!row) {
    debugLog("push notification %s unknown, skipping", notificationId)
    return "skipped"
  }
  if (row.status === "sent") {
    debugLog("push notification %s already sent, skipping", row.id)
    return "skipped"
  }

  const fail = async (error: string) => {
    await dbRun(db, `update "push_notification" set "status" = 'failed', "error" = ? where "id" = ?`, [
      error,
      row.id,
    ])
  }

  if (!row.endpoint || !row.p256dh || !row.auth) {
    await fail("subscription gone")
    return "failed"
  }

  const payload = JSON.stringify({
    title: row.title,
    body: row.body ?? "",
    url: row.url ?? "/",
    tag: `zkmoney-${row.id}`,
  })
  try {
    await sender.send(
      {
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
        expirationTime: row.expirationTime,
      },
      payload,
    )
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode
    if (statusCode === 404 || statusCode === 410) {
      if (row.subscriptionId) await deletePushSubscription(db, row.subscriptionId)
      await fail(`subscription expired (HTTP ${statusCode})`)
      debugLog("push notification %s: subscription expired (HTTP %d), pruned", row.id, statusCode)
      return "failed"
    }
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 429) {
      await fail(`push service rejected (HTTP ${statusCode})`)
      debugLog("push notification %s rejected (HTTP %d)", row.id, statusCode)
      return "failed"
    }
    // Transient (network, 5xx, 429): leave the row queued for a retry.
    debugLog(
      "push notification %s transient failure (%s), left queued",
      row.id,
      statusCode ?? (error as Error).message,
    )
    return "retry"
  }

  await dbRun(
    db,
    `update "push_notification" set "status" = 'sent', "error" = null, "sent_at" = ? where "id" = ?`,
    [new Date().toISOString(), row.id],
  )
  debugLog("push notification %s sent", row.id)
  return "sent"
}

export async function setNotificationMessageId(
  db: Db,
  notificationId: string,
  messageId: string,
): Promise<void> {
  await dbRun(db, `update "push_notification" set "sqs_message_id" = ? where "id" = ?`, [
    messageId,
    notificationId,
  ])
}
