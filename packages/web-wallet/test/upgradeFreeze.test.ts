import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import packageJson from "../package.json"
import {
  FREEZE_AT,
  freezesBuild,
  isFrozen,
  reloadAtFreeze,
  showFreezePage,
} from "../src/upgradeFreeze"

describe("upgrade freeze", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("freezes 30 minutes before the v6 payload, inside the maintenance window", () => {
    expect(new Date(FREEZE_AT).toISOString()).toBe("2026-10-26T08:00:00.000Z")
    expect(isFrozen(FREEZE_AT - 1)).toBe(false)
    expect(isFrozen(FREEZE_AT)).toBe(true)
  })

  it("freezes only a v5 production build", () => {
    expect(freezesBuild(packageJson.dependencies, false)).toBe(true)
    expect(freezesBuild(packageJson.dependencies, true)).toBe(false)
    expect(freezesBuild({ "@aztec-labs/aztec.js": "v6.0.0" }, false)).toBe(false)
  })

  it("reloads an open tab once, soon after the freeze starts", () => {
    let now = FREEZE_AT - 20_000
    const reload = vi.fn()
    reloadAtFreeze(reload, () => now)
    vi.advanceTimersByTime(15_000)
    expect(reload).not.toHaveBeenCalled()
    now = FREEZE_AT + 1
    vi.advanceTimersByTime(15_000)
    expect(reload).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it("reloads a tab that wakes from sleep past the freeze", () => {
    let now = FREEZE_AT - 3_600_000
    const reload = vi.fn()
    reloadAtFreeze(reload, () => now)
    now = FREEZE_AT + 3_600_000
    vi.advanceTimersByTime(15_000)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it("replaces the page with the maintenance page, which refreshes itself", async () => {
    vi.useRealTimers()
    await showFreezePage()
    expect(document.body.textContent).toContain("zk.money is down for planned maintenance")
    expect(document.querySelector('meta[http-equiv="refresh"]')).not.toBeNull()
    expect(document.getElementById("root")).toBeNull()
  })
})
