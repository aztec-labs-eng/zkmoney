import { expect, it, vi } from "vitest"
import packageJson from "../package.json"
import { FREEZE_AT, freezesBuild, reloadAtFreeze, showFreezePage } from "../src/upgradeFreeze"

it("freezes the v5 build only", () => {
  expect(freezesBuild(packageJson.dependencies, false)).toBe(true)
  expect(freezesBuild({ "@aztec-labs/aztec.js": "v6.0.0" }, false)).toBe(false)
})

it("reloads an open tab once the freeze passes", () => {
  vi.useFakeTimers()
  let now = FREEZE_AT - 1
  const reload = vi.fn()
  reloadAtFreeze(reload, () => now)
  vi.advanceTimersByTime(15_000)
  expect(reload).not.toHaveBeenCalled()
  now = FREEZE_AT + 3_600_000
  vi.advanceTimersByTime(60_000)
  expect(reload).toHaveBeenCalledTimes(1)
  vi.useRealTimers()
})

it("replaces the wallet with the maintenance page", async () => {
  await showFreezePage()
  expect(document.body.textContent).toContain("down for planned maintenance")
  expect(document.getElementById("root")).toBeNull()
})
