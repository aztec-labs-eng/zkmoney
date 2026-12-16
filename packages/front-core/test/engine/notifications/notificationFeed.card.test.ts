import { describe, expect, it } from "vitest"
import {
  deriveNotifications,
  type NotificationSources,
} from "../../../src/engine/notifications/notificationFeed"
import type { NotificationEvent } from "../../../src/engine/notifications/notifications"

const NOW = 1_800_000_000_000

const sources: NotificationSources = {
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  rotations: [],
  bridgeIns: { records: [], hydrated: true },
  deposits: { records: [], hydrated: true },
  withdrawals: { records: [], hydrated: true },
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: [],
  upgradePricing: { settled: true },
  processing: new Map(),
  registrations: [],
  requests: [],
  contactTags: new Set(),
  operations: { ended: [], running: [], records: [] },
  loaded: true,
}

const cardEvent = (id: string, event: string): NotificationEvent => ({
  id,
  at: NOW - 1000,
  kind: "cardEvent",
  data: { event, cardId: "c1", args: { merchant: "Cafe" } },
})

describe("card events in the bell", () => {
  it("lists a card event under its own id, and its tap opens the card tab", () => {
    const events = new Map([["card:n1", cardEvent("card:n1", "purchase.declined")]])
    const [entry] = deriveNotifications(sources, events, NOW)
    expect(entry).toMatchObject({
      id: "card:n1",
      pending: false,
      severity: "info",
      target: { type: "card.open" },
    })
  })

  it("marks a fraud report, a shortfall and a closed card as errors", () => {
    for (const event of ["fraud.reported", "shortfall", "card.closed"]) {
      const events = new Map([["card:e", cardEvent("card:e", event)]])
      expect(deriveNotifications(sources, events, NOW)[0]?.severity).toBe("error")
    }
  })
})
