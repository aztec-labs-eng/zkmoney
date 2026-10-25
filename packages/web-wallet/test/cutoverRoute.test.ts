import { describe, expect, it } from "vitest"
import {
  cutoverScreen,
  upgradeProgress,
  type CutoverInputs,
} from "../src/features/cutover/cutoverRoute"
import { remainingLabel } from "../src/features/cutover/MaintenanceScreen"

const FREEZE = Date.UTC(2026, 9, 26, 7, 30)
const ENDS = Date.UTC(2026, 9, 26, 13)

const base: CutoverInputs = {
  freezes: false,
  desktop: false,
  now: ENDS + 60_000,
  freezeAt: FREEZE,
  windowEnds: ENDS,
  upgrade: "none",
  record: null,
  empty: false,
}

/** A run stopped for the user, with what it had sent. */
const stop = (sent: {
  bootstrapTx?: string
  subscriptionTx?: string
}): CutoverInputs["record"] => ({
  phase: "needsAttention",
  bootstrapTx: undefined,
  subscriptionTx: undefined,
  ...sent,
})

describe("cutoverScreen (the Notes table, Figma 306:21092)", () => {
  it("shows the web the maintenance page during the window", () => {
    expect(cutoverScreen({ ...base, freezes: true, now: FREEZE + 1 })).toBe("maintenance")
    expect(cutoverScreen({ ...base, freezes: true, now: FREEZE - 1 })).toBe("home")
  })
  it("shows the desktop app its window choice, through and past the window", () => {
    expect(cutoverScreen({ ...base, freezes: true, desktop: true, now: FREEZE + 1 })).toBe("window")
    expect(cutoverScreen({ ...base, freezes: true, desktop: true, now: ENDS + 1 })).toBe("window")
  })
  it("opens Choose on a v6 launch with something to move, and Home with nothing", () => {
    expect(cutoverScreen({ ...base, upgrade: "offered" })).toBe("choose")
    expect(cutoverScreen({ ...base, upgrade: "offered", empty: true })).toBe("home")
  })
  it("shows the run while it goes, with or without this tab", () => {
    expect(cutoverScreen({ ...base, upgrade: "running" })).toBe("upgrading")
    expect(cutoverScreen({ ...base, upgrade: "finishing" })).toBe("upgrading")
  })
  it("tells a stop before anything was sent from one after", () => {
    expect(cutoverScreen({ ...base, upgrade: "stopped", record: stop({}) })).toBe("stopped")
    expect(
      cutoverScreen({
        ...base,
        upgrade: "stopped",
        record: stop({ bootstrapTx: "0x1" }),
      }),
    ).toBe("finish")
  })
  it("opens Home once done, while checking, and after a failed check", () => {
    for (const upgrade of ["none", "checking", "failed"] as const)
      expect(cutoverScreen({ ...base, upgrade })).toBe("home")
  })
})

describe("upgradeProgress", () => {
  it("counts the approvals into the first step", () => {
    expect(upgradeProgress("preparing", { approved: 0, total: 2 })).toMatchObject({
      percent: 1,
      step: 0,
    })
    expect(upgradeProgress("preparing", { approved: 1, total: 2 })).toMatchObject({
      percent: 16,
      step: 0,
    })
  })
  it("moves to the deposit, then the account update", () => {
    expect(upgradeProgress("funding")).toMatchObject({ percent: 38, step: 1 })
    expect(upgradeProgress("arriving")).toMatchObject({ percent: 85, step: 2 })
    expect(upgradeProgress("done").percent).toBe(100)
  })
})

describe("remainingLabel", () => {
  it("reads hours and minutes, and never goes negative", () => {
    expect(remainingLabel(2 * 3_600_000 + 45 * 60_000)).toBe("02h45")
    expect(remainingLabel(-5)).toBe("00h00")
  })
})
