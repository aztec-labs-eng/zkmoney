import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import {
  createUpgradeLocks,
  selectSourceCandidate,
  selectSourceSettled,
  selectUpgradeLock,
  upgradeLockTransition,
  type UpgradeLockEvent,
  type UpgradeLockRecord,
} from "../../../src/engine/account/upgradeLocks"

const P = "0xportal"
const OLD = "0xold"
const S = "0xsource"
const A = "0xacct"
const tip = { number: 7n, hash: "0xtip" }
const held: UpgradeLockRecord = { account: A, held: { portal: P, main: 5n } }
const current: UpgradeLockRecord = { account: A, current: P }
const aside: UpgradeLockRecord = { ...current, setAside: { portal: P, sources: [S] } }
const read = (priorFinal = false) => ({ empty: true as const, tip, priorFinal })

describe("upgradeLockTransition", () => {
  it.each<[string, UpgradeLockRecord | undefined, UpgradeLockEvent, UpgradeLockRecord | undefined]>(
    [
      [
        "takes the lock with its figure",
        undefined,
        { type: "take", portal: P, main: 5n },
        { account: A, held: { portal: P, main: 5n } },
      ],
      ["keeps a held lock's figure", held, { type: "take", portal: P, main: 9n }, undefined],
      [
        "takes over a lock held on another deployment",
        { account: A, held: { portal: OLD, main: 1n } },
        { type: "take", portal: P },
        { account: A, held: { portal: P } },
      ],
      [
        "releases a held lock",
        held,
        { type: "release", portal: P, unfinished: [] },
        { account: A, current: P },
      ],
      [
        "releases a pending account",
        undefined,
        { type: "release", portal: P, unfinished: [] },
        { account: A, current: P },
      ],
      [
        "leaves a released account",
        current,
        { type: "release", portal: P, unfinished: [] },
        undefined,
      ],
      [
        "keeps a lock held while a run is unfinished, with no complete check",
        held,
        { type: "release", portal: P, unfinished: [S] },
        undefined,
      ],
      [
        "keeps a lock held while a run whose source the check lists is unfinished",
        held,
        { type: "release", portal: P, unfinished: [OLD, S], listed: [S] },
        undefined,
      ],
      [
        "releases a lock held only for runs whose source the check no longer lists, setting them aside",
        held,
        { type: "release", portal: P, unfinished: [S], listed: [OLD] },
        aside,
      ],
      [
        "drops the runs set aside on a release with nothing unfinished",
        { ...aside, held: { portal: P } },
        { type: "release", portal: P, unfinished: [] },
        current,
      ],
      [
        "takes the lock with no figure for an unfinished run",
        undefined,
        { type: "runsRead", portal: P, unfinished: [S] },
        { account: A, held: { portal: P } },
      ],
      [
        "takes nothing with no unfinished run",
        undefined,
        { type: "runsRead", portal: P, unfinished: [] },
        undefined,
      ],
      [
        "keeps a held lock's figure",
        held,
        { type: "runsRead", portal: P, unfinished: [S] },
        undefined,
      ],
      [
        "takes nothing for a run the last release set aside",
        aside,
        { type: "runsRead", portal: P, unfinished: [S], listed: [OLD] },
        undefined,
      ],
      [
        "takes the lock for a set-aside run whose source a check lists again",
        aside,
        { type: "runsRead", portal: P, unfinished: [S], listed: [S] },
        { ...aside, held: { portal: P } },
      ],
      [
        "takes the lock for an unfinished run the release did not set aside",
        aside,
        { type: "runsRead", portal: P, unfinished: [S, OLD] },
        { ...aside, held: { portal: P } },
      ],
      [
        "reads another deployment's set-aside runs as none",
        { ...current, setAside: { portal: OLD, sources: [S] } },
        { type: "runsRead", portal: P, unfinished: [S] },
        { ...current, setAside: { portal: OLD, sources: [S] }, held: { portal: P } },
      ],
      ["marks a pending account made here", undefined, { type: "createdHere", portal: P }, current],
      ["never marks over a held lock", held, { type: "createdHere", portal: P }, undefined],
      [
        "marks a new identity made here",
        undefined,
        { type: "newAccount", portal: P },
        { account: A, createdOn: P, current: P },
      ],
      [
        "never marks a new identity over a held lock",
        held,
        { type: "newAccount", portal: P },
        undefined,
      ],
      [
        "records a first empty read once current",
        current,
        { type: "sourceRead", portal: P, source: S, read: read() },
        { ...current, sources: { [`${P}/${S}`]: tip } },
      ],
      [
        "waits on the tip of a first empty read, even one whose prior tip is final",
        current,
        { type: "sourceRead", portal: P, source: S, read: read(true) },
        { ...current, sources: { [`${P}/${S}`]: tip } },
      ],
      [
        "reads nothing while the lock is held",
        held,
        { type: "sourceRead", portal: P, source: S, read: read(true) },
        undefined,
      ],
      [
        "settles on a second empty read whose prior tip is final",
        { ...current, sources: { [`${P}/${S}`]: { number: 3n, hash: "0x3" } } },
        { type: "sourceRead", portal: P, source: S, read: read(true) },
        { ...current, sources: { [`${P}/${S}`]: "settled" } },
      ],
      [
        "waits on the new tip while the prior one is not final",
        { ...current, sources: { [`${P}/${S}`]: { number: 3n, hash: "0x3" } } },
        { type: "sourceRead", portal: P, source: S, read: read() },
        { ...current, sources: { [`${P}/${S}`]: tip } },
      ],
      [
        "keeps a settled source",
        { ...current, sources: { [`${P}/${S}`]: "settled" } },
        { type: "sourceRead", portal: P, source: S, read: read(true) },
        undefined,
      ],
      [
        "starts over on a read that finds funds",
        { ...held, sources: { [`${P}/${S}`]: tip, [`${P}/0xother`]: "settled" } },
        { type: "sourceRead", portal: P, source: S, read: { empty: false } },
        { ...held, sources: { [`${P}/0xother`]: "settled" } },
      ],
      [
        "has nothing to forget on a read that finds funds",
        current,
        { type: "sourceRead", portal: P, source: S, read: { empty: false } },
        undefined,
      ],
    ],
  )("%s", (_, saved, event, next) => {
    expect(upgradeLockTransition(A, saved, event)).toEqual(next)
  })
})

describe("the lock a record shows", () => {
  it("reads only the pinned deployment's marks", () => {
    expect(selectUpgradeLock(undefined, P)).toEqual({ state: "pending" })
    expect(selectUpgradeLock({ account: A, held: { portal: P, savings: 2n } }, P)).toEqual({
      state: "held",
      main: undefined,
      savings: 2n,
    })
    expect(selectUpgradeLock({ account: A, held: { portal: OLD }, current: P }, P)).toEqual({
      state: "released",
    })
    expect(selectUpgradeLock({ account: A, current: OLD }, P)).toEqual({ state: "pending" })
  })

  it("settles a source for a new identity, or once current with the source settled", () => {
    const settled = { ...current, sources: { [`${P}/${S}`]: "settled" as const } }
    expect(selectSourceSettled({ account: A, createdOn: P }, P, S)).toBe(true)
    expect(selectSourceSettled(settled, P, S)).toBe(true)
    expect(selectSourceSettled({ ...settled, held: { portal: P } }, P, S)).toBe(false)
    expect(selectSourceSettled(current, P, S)).toBe(false)
    expect(selectSourceCandidate({ ...current, sources: { [`${P}/${S}`]: tip } }, P, S)).toEqual(
      tip,
    )
    expect(selectSourceCandidate(settled, P, S)).toBeUndefined()
  })
})

describe("createUpgradeLocks", () => {
  const open = (entries: Map<string, string>) =>
    createUpgradeLocks({ db: openDatabase(memoryBackend(entries)) })
  const record = async (locks: ReturnType<typeof open>) =>
    (await loadRecords(locks.view)).find((r) => r.account === A)

  it("keeps a lock across a reload, by lowercase account", async () => {
    const entries = new Map<string, string>()
    await open(entries).apply("0xACCT", { type: "take", portal: P, main: 5n })
    expect(selectUpgradeLock(await record(open(entries)), P)).toEqual({ state: "held", main: 5n })
  })

  it("keeps the first figure when two takes race", async () => {
    const locks = open(new Map())
    await Promise.all([
      locks.apply(A, { type: "take", portal: P, main: 1n }),
      locks.apply(A, { type: "take", portal: P, main: 2n }),
    ])
    expect(selectUpgradeLock(await record(locks), P)).toEqual({ state: "held", main: 1n })
  })

  it("shows a release only once it is saved, and a failed one leaves the lock held", async () => {
    const entries = new Map<string, string>()
    const backend = memoryBackend(entries)
    const locks = createUpgradeLocks({ db: openDatabase(backend) })
    await locks.apply(A, { type: "take", portal: P, main: 5n })
    const apply = backend.apply.bind(backend)
    const full = new Error("disk full")
    backend.apply = () => Promise.reject(full)
    await expect(locks.apply(A, { type: "release", portal: P, unfinished: [] })).rejects.toBe(full)
    backend.apply = apply
    expect(selectUpgradeLock(await record(locks), P).state).toBe("held")
    expect(selectUpgradeLock(await record(open(entries)), P).state).toBe("held")
  })

  it("writes nothing for an event whose signal ended while it waited for the writer", async () => {
    const db = openDatabase(memoryBackend(new Map()))
    const locks = createUpgradeLocks({ db })
    await locks.apply(A, { type: "take", portal: P, main: 5n })
    let free!: () => void
    const writing = new Promise<void>((started) => {
      void db.write(() => {
        started()
        return new Promise<void>((resolve) => (free = resolve))
      })
    })
    await writing
    const ended = new AbortController()
    const release = locks.apply(A, { type: "release", portal: P, unfinished: [] }, ended.signal)
    ended.abort()
    free()
    expect(await release).toBeUndefined()
    expect(selectUpgradeLock(await record(locks), P).state).toBe("held")
  })
})
