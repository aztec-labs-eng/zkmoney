import { describe, expect, it } from "vitest"
import { scanShareShows, type ScanShareOpening } from "../../src/scan/scanShare"

const opening: ScanShareOpening = { routeKey: "/contacts", identityKey: "alice" }
const current = { routeKey: "/contacts", identityKey: "alice", scanAvailable: true }

describe("scanShareShows", () => {
  it("keeps an opening on its route and identity", () => {
    expect(scanShareShows(opening, current)).toBe(true)
  })

  it("closes an opening once the route, the identity or Scan availability changes", () => {
    expect(scanShareShows(opening, { ...current, routeKey: "/home" })).toBe(false)
    expect(scanShareShows(opening, { ...current, identityKey: undefined })).toBe(false)
    expect(scanShareShows(opening, { ...current, scanAvailable: false })).toBe(false)
  })
})
