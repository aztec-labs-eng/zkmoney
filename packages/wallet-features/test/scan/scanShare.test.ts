import { describe, expect, it } from "vitest"
import { scanShareShows, type ScanShareOpening } from "../../src/scan/scanShare"

const share: ScanShareOpening = {
  surface: "share",
  origin: "share",
  routeKey: "/contacts",
  identityKey: "alice",
}
const current = { routeKey: "/contacts", identityKey: "alice", scanAvailable: true }

describe("scanShareShows", () => {
  it("keeps an opening on its route and identity", () => {
    expect(scanShareShows(share, current)).toBe(true)
  })

  it("closes an opening once the route or the identity changes", () => {
    expect(scanShareShows(share, { ...current, routeKey: "/home" })).toBe(false)
    expect(scanShareShows(share, { ...current, identityKey: undefined })).toBe(false)
  })

  it("keeps Share without Scan, but not an opening with Scan at either end", () => {
    const locked = { ...current, scanAvailable: false }
    expect(scanShareShows(share, locked)).toBe(true)
    expect(scanShareShows({ ...share, surface: "scan", origin: "scan" }, locked)).toBe(false)
    expect(scanShareShows({ ...share, origin: "scan" }, locked)).toBe(false)
    expect(scanShareShows({ ...share, surface: "scan" }, locked)).toBe(false)
  })
})
