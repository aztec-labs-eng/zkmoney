// @vitest-environment node
/** The bell entry for funds left at the account's earlier address: live while moving or left, then moved. */
import { describe, expect, it } from "vitest"
import {
  deriveNotifications,
  type NotificationSources,
  type PreviousMove,
} from "../../../src/engine/notifications/notificationFeed"

const NOW = 1_800_000_000_000
const EARLIER = `0x${"Aa".repeat(32)}`
const ID = `previous-move:0x${"aa".repeat(32)}`

const sources = (previousMove?: PreviousMove): NotificationSources => ({
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  bugReports: [],
  rotations: [],
  bridgeIns: { records: [], hydrated: true },
  deposits: { records: [], hydrated: true },
  withdrawals: { records: [], hydrated: true },
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: [],
  processing: new Map(),
  registrations: [],
  requests: [],
  operations: { ended: [], running: [], records: [] },
  loaded: true,
  ...(previousMove && { previousMove }),
})

const entries = (state?: PreviousMove["state"]) =>
  deriveNotifications(sources(state && { address: EARLIER, state }), new Map(), NOW)

describe("the earlier address's bell entry", () => {
  it("is absent while nothing is moving or left", () => {
    expect(entries()).toEqual([])
  })

  it.each(["moving", "left"] as const)("runs pending while %s", (state) => {
    expect(entries(state)).toEqual([
      expect.objectContaining({
        id: `${ID}:${state}`,
        about: { kind: "previousMove", state },
        pending: true,
        severity: "info",
        target: { type: "previous.move" },
      }),
    ])
  })

  it("settles once the funds are moved, under an id of its own", () => {
    expect(entries("moved")).toEqual([
      expect.objectContaining({
        id: ID,
        about: { kind: "previousMove", state: "moved" },
        pending: false,
        severity: "success",
        target: { type: "previous.move" },
      }),
    ])
  })
})
