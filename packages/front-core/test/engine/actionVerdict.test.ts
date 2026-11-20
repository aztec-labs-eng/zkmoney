/** Whether an action may start, and the state the verdict reads off a front's Stores. */
import { describe, expect, it } from "vitest"
import {
  actionState,
  actionVerdict,
  actionVerdicts,
  type ActionReads,
} from "../../src/engine/actionVerdict"
import type { BackupRotationRecord } from "../../src/engine/backup/backupRotations"
import type { RecordSet } from "../../src/engine/store/persistentStore"
import { memoryStore } from "../../src/engine/store/store"

type State = Parameters<typeof actionVerdict>[1]
type Action = Parameters<typeof actionVerdict>[0]

const ready: State = {
  named: true,
  claimPending: false,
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
  "claim",
]

describe("whether an action may start", () => {
  it.each(ACTIONS)("starts %s once nothing waits", (action) => {
    expect(actionVerdict(action, ready)).toBe("open")
  })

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

  it("sends a pending tag claim home, except a deposit the registration owes", () => {
    const claiming = { ...ready, claimPending: true }
    for (const action of ["send", "withdraw", "link", "deposit", "receive", "requests"] as const)
      expect(actionVerdict(action, claiming)).toBe("home")
    expect(actionVerdict("deposit", { ...claiming, depositOwed: true })).toBe("open")
    expect(actionVerdict("savings", claiming)).toBe("open")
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
    for (const action of ["deposit", "receive", "requests", "savings", "claim"] as const)
      expect(actionVerdict(action, { ...ready, railPending: true })).toBe("open")
  })

  it("holds a new link and a Savings move, and nothing else, while a backup passkey add has yet to switch the account", () => {
    const adding = { ...ready, rerootPending: true }
    for (const action of ["link", "savings"] as const) {
      expect(actionVerdict(action, adding)).toBe("backup")
      expect(actionVerdict(action, { ...adding, upgrade: "offered" })).toBe("upgrade")
      expect(actionVerdict(action, { ...adding, demo: true })).toBe("open")
    }
    for (const action of ACTIONS.filter((a) => a !== "link" && a !== "savings"))
      expect(actionVerdict(action, adding)).toBe("open")
  })

  it("checks a new link and a Savings move while the rotations are not read, never opening them", () => {
    const unread = { ...ready, rerootPending: undefined }
    for (const action of ["link", "savings"] as const) {
      expect(actionVerdict(action, unread)).toBe("checking")
      expect(actionVerdict(action, { ...unread, demo: true })).toBe("open")
    }
    for (const action of ACTIONS.filter((a) => a !== "link" && a !== "savings"))
      expect(actionVerdict(action, unread)).toBe("open")
  })

  it("pauses only the actions that spend through the sponsor while a balance moves", () => {
    const moving = { ...ready, moving: true }
    for (const action of ["send", "withdraw", "link", "savings", "claim"] as const) {
      expect(actionVerdict(action, moving)).toBe("moving")
      expect(actionVerdict(action, { ...moving, demo: true })).toBe("open")
    }
    for (const action of ["deposit", "receive", "requests"] as const)
      expect(actionVerdict(action, moving)).toBe("open")
  })

  it("names what the account lacks ahead of a balance move", () => {
    const moving = { ...ready, moving: true }
    expect(actionVerdict("send", { ...moving, named: false })).toBe("name")
    expect(actionVerdict("send", { ...moving, claimPending: true })).toBe("home")
    expect(actionVerdict("send", { ...moving, upgrade: "offered" })).toBe("upgrade")
    expect(actionVerdict("withdraw", { ...moving, oldWithdrawable: true })).toBe("refund")
    expect(actionVerdict("send", { ...moving, railPending: true })).toBe("moving")
  })

  it("asks for the upgrade ahead of the rail an upgrade registers", () => {
    expect(actionVerdict("send", { ...ready, railPending: true, upgrade: "offered" })).toBe(
      "upgrade",
    )
  })
})

describe("every action's verdict", () => {
  it("answers each action at once", () => {
    expect(actionVerdicts({ ...ready, claimPending: true, rerootPending: true })).toEqual({
      send: "home",
      receive: "home",
      deposit: "home",
      withdraw: "home",
      link: "home",
      requests: "home",
      savings: "backup",
      claim: "open",
    })
  })
})

describe("the state the verdict reads off a front's Stores", () => {
  const ACCOUNT = `0x${"11".repeat(32)}`
  const rotation = (phase: BackupRotationRecord["phase"]) =>
    ({
      owner: "0xowner",
      phase,
      fundings: [],
      rotation: { builtOver: { l2Address: ACCOUNT } },
    } as unknown as BackupRotationRecord)
  const reads = (over: Partial<ActionReads> = {}): ActionReads => ({
    account: memoryStore({ address: ACCOUNT, named: true }).readonly,
    rotations: memoryStore<RecordSet<BackupRotationRecord>>({
      records: [],
      loaded: true,
      failed: false,
    }).readonly,
    claimPending: memoryStore(false).readonly,
    depositOwed: memoryStore(false).readonly,
    railPending: memoryStore<boolean | undefined>(false).readonly,
    upgrade: memoryStore("none" as const).readonly,
    lock: memoryStore({ state: "pending" as const, checked: true }).readonly,
    oldWithdrawable: memoryStore(false).readonly,
    demo: false,
    ...over,
  })

  it("reads a nameless account as unnamed, and no account as named", () => {
    const named = (value: { address: string; named: boolean } | null) =>
      actionState(reads({ account: memoryStore(value).readonly })).get().named
    expect(named({ address: ACCOUNT, named: true })).toBe(true)
    expect(named({ address: ACCOUNT, named: false })).toBe(false)
    expect(named(null)).toBe(true)
  })

  it.each([
    [{ records: [rotation("rerooted")], loaded: false, failed: false }, undefined, false],
    [{ records: [rotation("rerooted")], loaded: true, failed: true }, undefined, false],
    [{ records: [rotation("published")], loaded: true, failed: false }, true, false],
    [{ records: [rotation("rerooted")], loaded: true, failed: false }, false, true],
  ])("reads the switch and the balance move off the rotations %o", (set, rerootPending, moving) => {
    const state = actionState(reads({ rotations: memoryStore(set).readonly })).get()
    expect({ rerootPending: state.rerootPending, moving: state.moving }).toEqual({
      rerootPending,
      moving,
    })
  })

  it.each([
    [
      { state: "pending" as const, checked: false },
      { current: false, locked: false, lockChecked: false },
    ],
    [
      { state: "held" as const, checked: true },
      { current: false, locked: true, lockChecked: true },
    ],
    [
      { state: "released" as const, checked: true },
      { current: true, locked: false, lockChecked: true },
    ],
  ])("reads the upgrade lock %o", (lock, expected) => {
    const { current, locked, lockChecked } = actionState(
      reads({ lock: memoryStore(lock).readonly }),
    ).get()
    expect({ current, locked, lockChecked }).toEqual(expected)
  })
})
