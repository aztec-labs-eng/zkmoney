import { afterEach, describe, expect, it, vi } from "vitest"
import type { Db } from "../src/api/db"
import {
  createNotifications,
  listSubscriptionsForUsers,
  resolveUsers,
  type PushSender,
} from "../src/api/push"
import {
  dispatchNotifications,
  processQueueOnce,
  processSqsRecords,
  type PushQueue,
} from "../src/api/push-dispatch"
import {
  bindReservation,
  createTestBackend,
  pickName,
  signInWithSiwe,
  testSigner,
  type TestBackend,
} from "./helpers"

afterEach(() => vi.unstubAllGlobals())

const SUBSCRIPTION = {
  endpoint: "https://push.example/reg/abc",
  expirationTime: null,
  keys: { p256dh: "p256dh-key", auth: "auth-key" },
}

async function signedInBackend(
  campaign?: Parameters<typeof createTestBackend>[1],
): Promise<{ backend: TestBackend; cookie: string; db: Db; address: string }> {
  const backend = await createTestBackend("http://localhost:3000", campaign)
  const signer = testSigner()
  const jar = await signInWithSiwe(backend, signer)
  return {
    backend,
    cookie: jar.header(),
    db: { kind: "sqlite", database: backend.db.database },
    address: signer.address,
  }
}

function subscribe(backend: TestBackend, cookie: string, body: unknown = SUBSCRIPTION) {
  return backend.handler(
    new Request(`${backend.baseURL}/api/push/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "user-agent": "test-browser/2.0" },
      body: JSON.stringify(body),
    }),
  )
}

function userId(backend: TestBackend): string {
  return (backend.db.database.prepare('SELECT id FROM "user" LIMIT 1').get() as { id: string }).id
}

const okSender = (): PushSender & { send: ReturnType<typeof vi.fn> } => ({
  send: vi.fn(async () => {}),
})

const failingSender = (statusCode?: number): PushSender => ({
  send: async () => {
    const error = new Error(`push failure ${statusCode ?? "network"}`) as Error & {
      statusCode?: number
    }
    error.statusCode = statusCode
    throw error
  },
})

describe("GET /api/push/public-key", () => {
  it("serves the configured key and 404s while unconfigured", async () => {
    const configured = await createTestBackend("http://localhost:3000", {
      campaign: { pushPublicKey: "test-vapid-public-key" },
    })
    const res = await configured.handler(
      new Request(`${configured.baseURL}/api/push/public-key`),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ publicKey: "test-vapid-public-key" })

    const unconfigured = await createTestBackend()
    const missing = await unconfigured.handler(
      new Request(`${unconfigured.baseURL}/api/push/public-key`),
    )
    expect(missing.status).toBe(404)
  })
})

describe("POST /api/push/subscriptions", () => {
  it("rejects without a session and rejects malformed payloads", async () => {
    const backend = await createTestBackend()
    const unauthenticated = await backend.handler(
      new Request(`${backend.baseURL}/api/push/subscriptions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(SUBSCRIPTION),
      }),
    )
    expect(unauthenticated.status).toBe(401)

    const { backend: signedIn, cookie } = await signedInBackend()
    for (const bad of [
      {},
      { endpoint: "http://insecure.example/reg", keys: SUBSCRIPTION.keys },
      { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: "", auth: "a" } },
      "not-an-object",
    ]) {
      expect((await subscribe(signedIn, cookie, bad)).status).toBe(400)
    }
  })

  it("stores the subscription, awards the reward once, and upserts by endpoint", async () => {
    const { backend, cookie } = await signedInBackend()

    const first = await subscribe(backend, cookie)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ ok: true })

    const again = await subscribe(backend, cookie)
    expect(await again.json()).toEqual({ ok: true })

    const rows = backend.db.database
      .prepare('SELECT user_id, endpoint, p256dh, auth, user_agent FROM "push_subscription"')
      .all() as Record<string, string>[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      user_id: userId(backend),
      endpoint: SUBSCRIPTION.endpoint,
      p256dh: "p256dh-key",
      auth: "auth-key",
      user_agent: "test-browser/2.0",
    })

    const rewards = backend.db.database
      .prepare('SELECT type_id FROM "reward_action"')
      .all() as { type_id: string }[]
    expect(rewards).toEqual([{ type_id: "enable-push-notifications" }])
  })
})

describe("resolveUsers", () => {
  it("matches ids and handle/tag spellings case-insensitively", async () => {
    const { backend, cookie, db, address } = await signedInBackend()
    const id = userId(backend)
    // A siwe sign-up carries no handle yet; the reserve proxy binds it, update-user restates it.
    await bindReservation(backend, address, "goosetavo")
    const picked = await pickName(backend, cookie, "goosetavo", address)
    expect(picked.status).toBe(200)
    expect(await resolveUsers(db, { ids: [id] })).toEqual([{ id, handle: "goosetavo" }])
    for (const spelling of ["goosetavo", "@GooseTavo", "GOOSETAVO.zk.money"]) {
      expect(await resolveUsers(db, { handles: [spelling] })).toEqual([
        { id, handle: "goosetavo" },
      ])
    }
    expect(await resolveUsers(db, { handles: ["nobody"] })).toEqual([])
    expect(await resolveUsers(db, {})).toEqual([])
  })
})

async function broadcastSetup() {
  const { backend, cookie, db } = await signedInBackend()
  await subscribe(backend, cookie)
  const subscriptions = await listSubscriptionsForUsers(db, [userId(backend)])
  expect(subscriptions).toHaveLength(1)
  const [notificationId] = await createNotifications(db, subscriptions, {
    title: "You're in!",
    body: "Your zk.money spot is ready.",
    url: "/welcome",
  })
  const notification = () =>
    backend.db.database
      .prepare('SELECT status, error, sqs_message_id FROM "push_notification" WHERE id = ?')
      .get(notificationId) as { status: string; error: string | null; sqs_message_id: string | null }
  const subscriptionCount = () =>
    (backend.db.database.prepare('SELECT count(*) n FROM "push_subscription"').get() as { n: number })
      .n
  const activeSubscriptionCount = () =>
    (
      backend.db.database
        .prepare('SELECT count(*) n FROM "push_subscription" WHERE gone_at IS NULL')
        .get() as { n: number }
    ).n
  return {
    backend,
    cookie,
    db,
    notificationId,
    notification,
    subscriptionCount,
    activeSubscriptionCount,
  }
}

describe("direct dispatch (dev)", () => {
  const pushEnv = {
    vapidPublicKey: "pub",
    vapidPrivateKey: "priv",
    vapidSubject: "mailto:test@zk.money",
    sqsQueueUrl: undefined,
    sqsRegion: undefined,
  }

  it("sends, marks the row, and is idempotent on a second run", async () => {
    const { db, notificationId, notification } = await broadcastSetup()
    const sender = okSender()
    const totals = await dispatchNotifications(db, pushEnv, [notificationId], { sender })
    expect(totals).toMatchObject({ sent: 1, failed: 0, retry: 0 })
    expect(notification().status).toBe("sent")

    const [sub, payload] = sender.send.mock.calls[0]
    expect(sub).toMatchObject({ endpoint: SUBSCRIPTION.endpoint, p256dh: "p256dh-key" })
    // The id is the receipt token the service worker echoes back.
    expect(JSON.parse(payload)).toMatchObject({
      id: notificationId,
      title: "You're in!",
      url: "/welcome",
    })

    // Same ids again (an operator re-run): already-sent rows are skipped, not re-sent.
    const rerun = await dispatchNotifications(db, pushEnv, [notificationId], { sender })
    expect(rerun).toMatchObject({ sent: 0, skipped: 1 })
    expect(sender.send).toHaveBeenCalledTimes(1)
  })

  it("marks gone subscriptions (410), fails permanent errors, leaves transient queued", async () => {
    for (const [statusCode, expected] of [
      [410, { status: "failed", active: 0 }],
      [400, { status: "failed", active: 1 }],
      [503, { status: "queued", active: 1 }],
    ] as const) {
      const { db, backend, notificationId, notification, subscriptionCount, activeSubscriptionCount } =
        await broadcastSetup()
      await dispatchNotifications(db, pushEnv, [notificationId], {
        sender: failingSender(statusCode),
      })
      expect(notification().status).toBe(expected.status)
      // Gone rows are kept for notification history but stop being broadcast targets.
      expect(subscriptionCount()).toBe(1)
      expect(activeSubscriptionCount()).toBe(expected.active)
      expect(await listSubscriptionsForUsers(db, [userId(backend)])).toHaveLength(expected.active)
    }
  })

  it("settles a notification aimed at a gone subscription without burning a send", async () => {
    const { db, backend, notificationId, notification } = await broadcastSetup()
    // A second notification recorded while the subscription was live...
    const [later] = await createNotifications(
      db,
      await listSubscriptionsForUsers(db, [userId(backend)]),
      { title: "Still there?" },
    )
    // ...whose subscription the push service then reports gone.
    await dispatchNotifications(db, pushEnv, [notificationId], { sender: failingSender(410) })
    expect(notification().status).toBe("failed")

    const sender = okSender()
    const totals = await dispatchNotifications(db, pushEnv, [later], { sender })
    expect(totals).toMatchObject({ sent: 0, failed: 1 })
    expect(sender.send).not.toHaveBeenCalled()
    const row = backend.db.database
      .prepare('SELECT status, error FROM "push_notification" WHERE id = ?')
      .get(later) as { status: string; error: string }
    expect(row).toEqual({ status: "failed", error: "subscription gone" })
  })

  it("a re-subscribe revives a gone endpoint", async () => {
    const { db, backend, cookie, notificationId, activeSubscriptionCount } = await broadcastSetup()
    await dispatchNotifications(db, pushEnv, [notificationId], { sender: failingSender(410) })
    expect(activeSubscriptionCount()).toBe(0)
    await subscribe(backend, cookie)
    expect(activeSubscriptionCount()).toBe(1)
  })

  it("enqueues to SQS instead when a queue is configured, stamping message ids", async () => {
    const { db, notificationId, notification } = await broadcastSetup()
    const queue: PushQueue = {
      enqueue: async (entries) =>
        new Map(entries.map((entry, i) => [entry.notificationId, `sqs-msg-${i}`])),
      receive: async () => [],
      delete: async () => {},
    }
    const totals = await dispatchNotifications(
      db,
      { ...pushEnv, sqsQueueUrl: "https://sqs.example/queue", sqsRegion: "eu-west-2" },
      [notificationId],
      { queue },
    )
    expect(totals.queued).toBe(1)
    expect(notification()).toMatchObject({ status: "queued", sqs_message_id: "sqs-msg-0" })
  })
})

describe("worker queue processing", () => {
  const pushEnv = {
    vapidPublicKey: "pub",
    vapidPrivateKey: "priv",
    vapidSubject: "mailto:test@zk.money",
    sqsQueueUrl: "https://sqs.example/queue",
    sqsRegion: "eu-west-2",
  }

  it("delivers and deletes settled messages, keeps transient ones for redelivery", async () => {
    const { db, notificationId, notification } = await broadcastSetup()
    const deleted: string[] = []
    const queueWith = (sender: PushSender): PushQueue => ({
      enqueue: async () => new Map(),
      receive: async () => [{ receiptHandle: `rh-${deleted.length}`, notificationId }],
      delete: async (handle) => {
        deleted.push(handle)
      },
    })

    // Transient failure: message survives for the visibility-timeout redelivery.
    await processQueueOnce(db, pushEnv, { queue: queueWith(failingSender(503)), sender: failingSender(503) })
    expect(deleted).toHaveLength(0)
    expect(notification().status).toBe("queued")

    // Redelivery succeeds: row sent, message deleted.
    const sender = okSender()
    await processQueueOnce(db, pushEnv, { queue: queueWith(sender), sender })
    expect(deleted).toHaveLength(1)
    expect(notification().status).toBe("sent")

    // A duplicate redelivery of the now-sent row is skipped but still deleted.
    await processQueueOnce(db, pushEnv, { queue: queueWith(sender), sender })
    expect(deleted).toHaveLength(2)
    expect(sender.send).toHaveBeenCalledTimes(1)
  })

  it("processSqsRecords (the Lambda handler shape) reports only transient outcomes back", async () => {
    const { db, notificationId, notification } = await broadcastSetup()
    const record = (id: string, body: string) => ({ messageId: id, body })
    const goodBody = JSON.stringify({ notificationId })

    // Transient failure: the message id comes back so Lambda returns it to the queue.
    const transient = await processSqsRecords(db, failingSender(503), [
      record("m-transient", goodBody),
      record("m-malformed", "not-json"),
    ])
    expect(transient.batchItemFailures).toEqual([{ itemIdentifier: "m-transient" }])
    expect(notification().status).toBe("queued")

    // Redelivery succeeds; a later duplicate is skipped. Both settle (no failures reported).
    const sender = okSender()
    for (const messageId of ["m-retry", "m-duplicate"]) {
      const result = await processSqsRecords(db, sender, [record(messageId, goodBody)])
      expect(result.batchItemFailures).toEqual([])
    }
    expect(notification().status).toBe("sent")
    expect(sender.send).toHaveBeenCalledTimes(1)
  })
})

describe("POST /api/push/receipts", () => {
  const report = (backend: TestBackend, body: unknown) =>
    backend.handler(
      new Request(`${backend.baseURL}/api/push/receipts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    )

  it("records each event's first-seen timestamp independently, out of order and repeat-proof", async () => {
    const { backend, notificationId } = await broadcastSetup()
    const row = () =>
      backend.db.database
        .prepare(
          'SELECT delivered_at, clicked_at, dismissed_at FROM "push_notification" WHERE id = ?',
        )
        .get(notificationId) as {
        delivered_at: string | null
        clicked_at: string | null
        dismissed_at: string | null
      }

    // No session cookie anywhere here: the notification id is the authorization.
    // Out of order: the click lands before its delivered report and both stick.
    const clicked = await report(backend, { id: notificationId, event: "clicked" })
    expect(clicked.status).toBe(200)
    expect(await clicked.json()).toEqual({ ok: true })
    expect(row().clicked_at).toBeTruthy()
    expect(row().delivered_at).toBeNull()

    await report(backend, { id: notificationId, event: "delivered" })
    await report(backend, { id: notificationId, event: "dismissed" })
    expect(row().delivered_at).toBeTruthy()
    expect(row().dismissed_at).toBeTruthy()

    // A repeat (duplicate push event, SQS-style at-least-once) never moves the first timestamp.
    backend.db.database
      .prepare('UPDATE "push_notification" SET clicked_at = ? WHERE id = ?')
      .run("first-seen-sentinel", notificationId)
    await report(backend, { id: notificationId, event: "clicked" })
    expect(row().clicked_at).toBe("first-seen-sentinel")
  })

  it("answers ok for unknown ids without recording anything", async () => {
    const { backend } = await broadcastSetup()
    const res = await report(backend, {
      id: "00000000-0000-0000-0000-000000000000",
      event: "delivered",
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    const recorded = backend.db.database
      .prepare('SELECT count(*) n FROM "push_notification" WHERE delivered_at IS NOT NULL')
      .get() as { n: number }
    expect(recorded.n).toBe(0)
  })

  it("rejects malformed reports", async () => {
    const { backend, notificationId } = await broadcastSetup()
    for (const bad of [
      {},
      { id: notificationId },
      { event: "clicked" },
      { id: notificationId, event: "seen" },
      { id: 5, event: "clicked" },
      { id: "x".repeat(65), event: "clicked" },
      "not-json",
    ]) {
      expect((await report(backend, bad)).status).toBe(400)
    }
  })
})
