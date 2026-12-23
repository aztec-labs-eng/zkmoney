// @vitest-environment node
/** A backup add's and an earlier address's bell entries open where their work runs. */
import { describe, expect, it } from "vitest"
import type { NotificationEntry } from "@obsidion/front-core"
import { notificationRoute } from "../../src/ui/shell/NotificationsPanel/notificationRoute"

/** The session the route reads; neither target reads it. */
const session = {} as never

const entry = (target: NotificationEntry["target"]): NotificationEntry => ({
  id: "x",
  about: { kind: "backupAdd", step: 2 },
  timestampMs: 0,
  icon: "",
  severity: "info",
  pending: false,
  read: false,
  firstSeenAt: 0,
  target,
})

describe("the earlier address's move notification", () => {
  it("opens Settings at Account history, where the move runs", () => {
    expect(notificationRoute(entry({ type: "previous.move" }), session)).toEqual({
      to: "/settings",
      state: { openAccountHistory: true },
    })
  })
})

describe("a declined request's notification", () => {
  it("opens the chat with its payer", () => {
    expect(notificationRoute(entry({ type: "contact.chat", tag: "ada" }), session)).toEqual({
      to: "/contacts/ada",
    })
  })
})

describe("a backup add's notification", () => {
  it("opens the Passkeys sheet, which shows the add's current screen", () => {
    expect(notificationRoute(entry({ type: "backup.add" }), session)).toEqual({
      to: "/activity",
      state: { openPasskeys: true },
    })
  })
})
