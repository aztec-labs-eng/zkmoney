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
import { createTestBackend, mockXOAuth, signInWithMockedX, type TestBackend } from "./helpers"

afterEach(() => vi.unstubAllGlobals())

const SUBSCRIPTION = {
  endpoint: "https://push.example/reg/abc",
  expirationTime: null,
  keys: { p256dh: "p256dh-key", auth: "auth-key" },
}

async function signedInBackend(
  campaign?: Parameters<typeof createTestBackend>[1],
): Promise<{ backend: TestBackend; cookie: string; db: Db }> {
  const backend = await createTestBackend("http://localhost:3000", campaign)
  mockXOAuth()
  const jar = await signInWithMockedX(backend)
  vi.unstubAllGlobals()
  return { backend, cookie: jar.header(), db: { kind: "sqlite", database: backend.db.database } }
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
    expect(await first.json()).toEqual({ ok: true, awarded: true })

    const again = await subscribe(backend, cookie)
    expect(await again.json()).toEqual({ ok: true, awarded: false })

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
    const { backend, db } = await signedInBackend()
    const id = userId(backend)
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
  return { backend, db, notificationId, notification, subscriptionCount }
}

describe("direct dispatch (dev)", () => {
  const pushEnv = {
    vapidPublicKey: "pub",
    vapidPrivateKey: "priv",
    vapidSubject: "mailto:test@zk.money",
    sqsQueueUrl: undefined,
    sqsRegion: undefined,
    sqsAccessKeyId: undefined,
    sqsSecretAccessKey: undefined,
  }

  it("sends, marks the row, and is idempotent on a second run", async () => {
    const { db, notificationId, notification } = await broadcastSetup()
    const sender = okSender()
    const totals = await dispatchNotifications(db, pushEnv, [notificationId], { sender })
    expect(totals).toMatchObject({ sent: 1, failed: 0, retry: 0 })
    expect(notification().status).toBe("sent")

    const [sub, payload] = sender.send.mock.calls[0]
    expect(sub).toMatchObject({ endpoint: SUBSCRIPTION.endpoint, p256dh: "p256dh-key" })
    expect(JSON.parse(payload)).toMatchObject({ title: "You're in!", url: "/welcome" })

    // Same ids again (an operator re-run): already-sent rows are skipped, not re-sent.
    const rerun = await dispatchNotifications(db, pushEnv, [notificationId], { sender })
    expect(rerun).toMatchObject({ sent: 0, skipped: 1 })
    expect(sender.send).toHaveBeenCalledTimes(1)
  })

  it("prunes gone subscriptions (410), fails permanent errors, leaves transient queued", async () => {
    for (const [statusCode, expected] of [
      [410, { status: "failed", subscriptions: 0 }],
      [400, { status: "failed", subscriptions: 1 }],
      [503, { status: "queued", subscriptions: 1 }],
    ] as const) {
      const { db, notificationId, notification, subscriptionCount } = await broadcastSetup()
      await dispatchNotifications(db, pushEnv, [notificationId], {
        sender: failingSender(statusCode),
      })
      expect(notification().status).toBe(expected.status)
      expect(subscriptionCount()).toBe(expected.subscriptions)
    }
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
    sqsAccessKeyId: undefined,
    sqsSecretAccessKey: undefined,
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
