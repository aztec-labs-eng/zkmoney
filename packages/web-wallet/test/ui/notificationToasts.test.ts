// @vitest-environment node
/** The bell toasts an outcome once: never a live row, a read entry, or the backlog behind it. */
import type { NotificationEntry } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { freshToasts, toastKey } from "../../src/ui/NotificationsPanel/NotificationsPanel"

const entry = (patch: Partial<NotificationEntry>): NotificationEntry => ({
  id: "contact:added:0x1",
  about: {
    kind: "event",
    event: {
      id: "contact:added:0x1",
      at: 1,
      kind: "contactAdded",
      data: { address: "0x1", contactId: "0x1" },
    },
  },
  timestampMs: 1,
  severity: "success",
  icon: "",
  pending: false,
  read: false,
  firstSeenAt: 10,
  target: { type: "contact.added", contactId: "0x1" },
  ...patch,
})

describe("freshToasts", () => {
  it("never toasts a live row", () => {
    expect(freshToasts([entry({ pending: true })], new Set(), 0)).toEqual([])
  })

  it("toasts the outcome of a row it watched in flight", () => {
    const seen = new Set([toastKey(entry({ pending: true }))])
    expect(freshToasts([entry({})], seen, 0)).toHaveLength(1)
  })

  it("toasts a settled entry once, never one already read or first seen before the bell", () => {
    expect(freshToasts([entry({})], new Set([toastKey(entry({}))]), 0)).toEqual([])
    expect(freshToasts([entry({ read: true })], new Set(), 0)).toEqual([])
    expect(freshToasts([entry({})], new Set(), 11)).toEqual([])
  })

  it("toasts once a live row from before the bell that settles while it watches", () => {
    let seen = new Set([toastKey(entry({ pending: true }))])
    const settled = [entry({})]
    expect(freshToasts(settled, seen, 11)).toHaveLength(1)
    seen = new Set(settled.map(toastKey))
    expect(freshToasts(settled, seen, 11)).toEqual([])
    // One already settled when the bell mounted stays history.
    expect(freshToasts(settled, new Set(), 11)).toEqual([])
  })
})
