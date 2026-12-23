import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineNotifications, NotificationItem } from "@obsidion/mobile-engine/protocol"
import { alertEntry, followAlerts } from "../../../src/logic/notifications/alerts.ts"

/** The native side: `tap` stands for a tapped alert, which waits until the app takes it. */
function nativeAlerts(waiting: string | null = null) {
  let listener = () => {}
  return {
    takeAlert: async () => {
      const taken = waiting
      waiting = null
      return taken
    },
    addListener: (_: "onAlert", next: () => void) => {
      listener = next
      return { remove() {} }
    },
    async tap(id: string) {
      waiting = id
      listener()
      await settled()
    },
  }
}
const settled = () => new Promise((done) => setImmediate(done))

test("holds the alert that opened the app, then each one tapped, until its entry opened", async () => {
  const native = nativeAlerts("first")
  const alerts = followAlerts(native)
  await settled()
  assert.equal(alerts.get(), "first")
  await native.tap("second")
  // The first one's entry opens late, which leaves the second one waiting.
  alerts.done("first")
  assert.equal(alerts.get(), "second")
  alerts.done("second")
  assert.equal(alerts.get(), undefined)
})

test("holds nothing on a phone that checks nothing in the background", async () => {
  const alerts = followAlerts({ addListener: () => assert.fail() })
  await settled()
  assert.equal(alerts.get(), undefined)
})

test("finds a tapped alert's entry once Notifications lists it and it opens something", () => {
  const item: NotificationItem = {
    id: "request-declined:0x01",
    title: "",
    description: "",
    ts: 1,
    severity: "info",
    icon: "xmark.circle.fill",
    pending: false,
    read: false,
    opens: { chat: "cara" },
  }
  const waits = { ...item, id: "claimed-paid:0x02", opens: { request: "0x02" } }
  const request = { id: "0xAB", tag: "ann", amount: "$5.00", ts: 1, read: false }
  const listed: EngineNotifications = { items: [item, waits], requests: [request] }
  assert.deepEqual(alertEntry(item.id, listed, undefined), { item })
  assert.deepEqual(alertEntry("0xab", listed, undefined), { request })
  assert.equal(alertEntry(waits.id, listed, { items: [], complete: false }), undefined)
  assert.equal(alertEntry(item.id, undefined, undefined), undefined)
})
