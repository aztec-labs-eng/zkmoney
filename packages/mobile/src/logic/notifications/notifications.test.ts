import assert from "node:assert/strict"
import { test } from "node:test"
import type { NotificationItem } from "@obsidion/mobile-engine/protocol"
import { notificationMark, unreadCount } from "./notifications.ts"

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
  id: "a",
  title: "Paylink claimed",
  description: "@leo paid you $25.00",
  ts: 1,
  severity: "success",
  icon: "checkmark.circle.fill",
  pending: false,
  read: false,
  ...over,
})

test("an entry's disc spins while its work runs, and turns bad on a failure", () => {
  assert.equal(notificationMark(item({ pending: true })), "pending")
  assert.deepEqual(notificationMark(item()), { icon: "check", tone: "brand" })
  assert.deepEqual(notificationMark(item({ severity: "error", icon: "xmark.circle.fill" })), {
    icon: "x-bold",
    tone: "bad",
  })
  assert.deepEqual(notificationMark(item({ icon: "sparkles" })), { icon: "bell", tone: "brand" })
})

test("the bell counts the entries not yet seen", () => {
  assert.equal(unreadCount(undefined), 0)
  assert.equal(
    unreadCount({ items: [item(), item({ id: "b", read: true }), item({ id: "c" })] }),
    2,
  )
})
