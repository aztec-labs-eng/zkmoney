/** The press guard: what a press starts, holds or asks for, per showing of the screen that pressed it. */
import { describe, expect, it, vi } from "vitest"
import type { ActionState, WalletAction } from "../../src/actionGate"
import { openActionGuard, type ActionGuardInputs } from "../../src/flows/actionGuard"

const ready: ActionState = {
  named: true,
  claimPending: false,
  registrationsUnread: false,
  depositOwed: false,
  railPending: false,
  upgrade: "none",
  rerootPending: false,
  current: false,
  locked: false,
  lockChecked: true,
  demo: false,
  oldWithdrawable: false,
  moving: false,
}

/** A guard over `state` on a screen that shows, with the presses it started counted. */
function world(state: Partial<ActionState>) {
  const openMigrationDialog = vi.fn<ActionGuardInputs["openMigrationDialog"]>()
  const flow = openActionGuard(() => ({
    state: { ...ready, ...state },
    page: { platform: { errors: { report: () => {} } } },
    openMigrationDialog,
  }))
  let shown = new AbortController()
  flow.start(shown.signal)
  let runs = 0
  return {
    press: (action: WalletAction, options?: { hold?: boolean }) =>
      flow.press(action, () => void runs++, options),
    /** The screen goes, and with `again` shows again as StrictMode replays it. */
    leave: (again = false) => {
      shown.abort()
      shown = new AbortController()
      if (again) flow.start(shown.signal)
    },
    runs: () => runs,
    /** What the upgrade sheet last opened for. */
    sheet: () => openMigrationDialog.mock.lastCall?.[0],
  }
}

describe("the press guard", () => {
  it("holds a press in the upgrade sheet while the check runs, and starts it when none is needed", () => {
    const w = world({ upgrade: "checking" })
    w.press("savings")
    expect(w.runs()).toBe(0)
    expect(w.sheet()?.action).toBe("savings")
    w.sheet()!.then!()
    expect(w.runs()).toBe(1)
  })

  it("starts a held press from a screen that StrictMode showed again", () => {
    const w = world({ upgrade: "checking" })
    w.leave(true)
    w.press("claim")
    w.sheet()!.then!()
    expect(w.runs()).toBe(1)
  })

  it("drops a held press once the screen that pressed it is gone", () => {
    const w = world({ upgrade: "checking" })
    w.press("claim")
    w.leave()
    w.sheet()!.then!()
    expect(w.runs()).toBe(0)
  })

  it("sends a navigation press on while the check runs, and asks for an upgrade known to be needed", () => {
    const checking = world({ upgrade: "checking" })
    checking.press("requests", { hold: false })
    expect(checking.runs()).toBe(1)
    const offered = world({ upgrade: "offered" })
    offered.press("requests", { hold: false })
    expect(offered.runs()).toBe(0)
    expect(offered.sheet()).toEqual({ action: "requests" })
  })
})
