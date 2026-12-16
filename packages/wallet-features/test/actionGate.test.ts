import { describe, expect, it } from "vitest"
import { actionVerdict, actionWaitCode } from "../src/actionGate"

type State = Parameters<typeof actionVerdict>[1]
type Action = Parameters<typeof actionVerdict>[0]

const ready: State = {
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
const ACTIONS: Action[] = [
  "send",
  "receive",
  "deposit",
  "withdraw",
  "link",
  "requests",
  "savings",
  "trade",
  "claim",
]

describe("whether an action may start", () => {
  it.each(ACTIONS)("starts %s once nothing waits", (action) => {
    expect(actionVerdict(action, ready)).toBe("open")
  })

  it.each(["deposit", "withdraw"] as const)(
    "holds the usual %s exception while an upgrade is in flight, including on reopen",
    (action) => {
      const exceptions = { ...ready, current: true, depositOwed: true, oldWithdrawable: true }
      expect(actionVerdict(action, { ...exceptions, upgrade: "running" })).toBe("upgrade")
      expect(actionVerdict(action, { ...exceptions, locked: true })).toBe("upgrade")
      expect(actionVerdict(action, { ...exceptions, lockChecked: false })).toBe("holding")
      expect(actionVerdict(action, exceptions)).toBe(action === "withdraw" ? "refund" : "open")
    },
  )

  it.each(ACTIONS)("asks to upgrade first while %s waits on a known upgrade", (action) => {
    for (const upgrade of ["offered", "running", "stopped"] as const)
      expect(actionVerdict(action, { ...ready, upgrade, current: true })).toBe("upgrade")
    for (const upgrade of ["finishing", "failed"] as const)
      expect(actionVerdict(action, { ...ready, upgrade })).toBe("upgrade")
  })

  it.each(ACTIONS)("holds %s while whether to upgrade is not known", (action) => {
    expect(actionVerdict(action, { ...ready, upgrade: "checking" })).toBe("holding")
  })

  it.each(ACTIONS)("never holds %s for an account current on this version", (action) => {
    for (const upgrade of ["checking", "failed", "finishing"] as const)
      expect(actionVerdict(action, { ...ready, upgrade, current: true })).toBe("open")
  })

  it.each(ACTIONS)(
    "asks to upgrade first while the lock is held, even if %s's account is current",
    (action) => {
      for (const upgrade of ["none", "checking", "failed"] as const)
        expect(actionVerdict(action, { ...ready, upgrade, current: true, locked: true })).toBe(
          "upgrade",
        )
    },
  )

  it.each(ACTIONS)("holds %s until the page has read the account's upgrade runs", (action) => {
    expect(actionVerdict(action, { ...ready, current: true, lockChecked: false })).toBe("holding")
  })

  it("never holds the demo", () => {
    for (const action of ACTIONS)
      expect(actionVerdict(action, { ...ready, upgrade: "offered", demo: true })).toBe("open")
  })

  it("asks a nameless account for a name before anything else", () => {
    const nameless = { ...ready, named: false, upgrade: "offered" as const }
    for (const action of ["send", "withdraw", "link", "deposit"] as const)
      expect(actionVerdict(action, nameless)).toBe("name")
    expect(actionVerdict("receive", nameless)).toBe("upgrade")
  })

  it("refunds an old version's funds on withdraw, ahead of the name, claim, upgrade and rail", () => {
    const blocked = {
      ...ready,
      oldWithdrawable: true,
      named: false,
      claimPending: true,
      upgrade: "offered" as const,
      railPending: true,
    }
    expect(actionVerdict("withdraw", blocked)).toBe("refund")
    expect(actionVerdict("send", { ...ready, oldWithdrawable: true, upgrade: "offered" })).toBe(
      "upgrade",
    )
  })

  it("opens the balance's actions and Requests while the tag claim lands, with no later check", () => {
    const claiming = {
      ...ready,
      claimPending: true,
      upgrade: "offered" as const,
      railPending: true,
      moving: true,
      rerootPending: true,
    }
    for (const action of ["send", "withdraw", "link", "requests"] as const)
      expect(actionVerdict(action, claiming)).toBe("open")
    expect(actionVerdict("send", { ...claiming, named: false })).toBe("name")
  })

  it("sends a pending tag claim home for Receive and Deposit, except a deposit it owes", () => {
    const claiming = { ...ready, claimPending: true }
    for (const action of ["deposit", "receive"] as const)
      expect(actionVerdict(action, claiming)).toBe("home")
    expect(actionVerdict("deposit", { ...claiming, depositOwed: true })).toBe("open")
    expect(actionVerdict("savings", claiming)).toBe("open")
  })

  it("opens Receive while the registrations can't be read, still behind the upgrade", () => {
    const unread = { ...ready, claimPending: true, registrationsUnread: true }
    expect(actionVerdict("receive", unread)).toBe("open")
    expect(actionVerdict("receive", { ...unread, upgrade: "offered" })).toBe("upgrade")
    expect(actionVerdict("deposit", unread)).toBe("home")
  })

  it("keeps a deposit the registration owes open, whatever the upgrade's state", () => {
    for (const upgrade of ["checking", "failed", "offered"] as const) {
      expect(actionVerdict("deposit", { ...ready, depositOwed: true, upgrade })).toBe("open")
      expect(actionVerdict("send", { ...ready, depositOwed: true, upgrade })).not.toBe("open")
    }
  })

  it("waits on the sponsored rail only for the actions it carries", () => {
    for (const action of ["send", "withdraw", "link"] as const) {
      expect(actionVerdict(action, { ...ready, railPending: undefined })).toBe("checking")
      expect(actionVerdict(action, { ...ready, railPending: true })).toBe("registering")
    }
    for (const action of ["deposit", "receive", "requests", "savings", "trade", "claim"] as const)
      expect(actionVerdict(action, { ...ready, railPending: true })).toBe("open")
  })

  it("holds a new link, a Savings move and a trade, and nothing else, while a backup passkey add has yet to switch the account", () => {
    const adding = { ...ready, rerootPending: true }
    for (const action of ["link", "savings", "trade"] as const) {
      expect(actionVerdict(action, adding)).toBe("backup")
      expect(actionVerdict(action, { ...adding, upgrade: "offered" })).toBe("upgrade")
      expect(actionVerdict(action, { ...adding, demo: true })).toBe("open")
    }
    for (const action of ACTIONS.filter((a) => !["link", "savings", "trade"].includes(a)))
      expect(actionVerdict(action, adding)).toBe("open")
  })

  it("checks a new link, a Savings move and a trade while the rotations are not read, never opening them", () => {
    const unread = { ...ready, rerootPending: undefined }
    for (const action of ["link", "savings", "trade"] as const) {
      expect(actionVerdict(action, unread)).toBe("checking")
      expect(actionVerdict(action, { ...unread, demo: true })).toBe("open")
    }
    for (const action of ACTIONS.filter((a) => !["link", "savings", "trade"].includes(a)))
      expect(actionVerdict(action, unread)).toBe("open")
  })

  it("pauses only the actions that spend through the sponsor while a balance moves", () => {
    const moving = { ...ready, moving: true }
    for (const action of ["send", "withdraw", "link", "savings", "trade", "claim"] as const) {
      expect(actionVerdict(action, moving)).toBe("moving")
      expect(actionVerdict(action, { ...moving, demo: true })).toBe("open")
    }
    for (const action of ["deposit", "receive", "requests"] as const)
      expect(actionVerdict(action, moving)).toBe("open")
  })

  it("names what the account lacks ahead of a balance move", () => {
    const moving = { ...ready, moving: true }
    expect(actionVerdict("send", { ...moving, named: false })).toBe("name")
    expect(actionVerdict("deposit", { ...moving, claimPending: true })).toBe("home")
    expect(actionVerdict("send", { ...moving, upgrade: "offered" })).toBe("upgrade")
    expect(actionVerdict("withdraw", { ...moving, oldWithdrawable: true })).toBe("refund")
    expect(actionVerdict("send", { ...moving, railPending: true })).toBe("moving")
  })

  it("asks for the upgrade ahead of the rail an upgrade registers", () => {
    expect(actionVerdict("send", { ...ready, railPending: true, upgrade: "offered" })).toBe(
      "upgrade",
    )
  })

  it("says why a press waits on a backup passkey, and nothing for any other verdict", () => {
    expect(actionWaitCode("send", "moving")).toBe("backupPasskey.balanceMoving")
    expect(actionWaitCode("savings", "moving")).toBe("backupPasskey.balanceMoving")
    expect(actionWaitCode("savings", "backup")).toBe("backupPasskey.savingsWaits")
    expect(actionWaitCode("trade", "backup")).toBe("backupPasskey.tradeWaits")
    expect(actionWaitCode("link", "backup")).toBe("backupPasskey.linkWaits")
    for (const verdict of [
      "open",
      "name",
      "home",
      "upgrade",
      "holding",
      "checking",
      "registering",
      "refund",
    ] as const)
      expect(actionWaitCode("link", verdict)).toBeUndefined()
  })
})
