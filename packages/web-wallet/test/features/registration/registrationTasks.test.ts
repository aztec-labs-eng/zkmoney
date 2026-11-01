// The registration rail's tasks over fakes of their reads: each one's cadence, the milestones it
// waits for, its backoff, and the work it leaves undone.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  task,
  type IdentityView,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  waitForRegistrationMessage,
} from "@obsidion/sdk"
import type { RegistrationPending } from "../../../src/features/registration/registrationRail"
import {
  sponsoredRailPending,
  type RailPending,
} from "../../../src/features/registration/sponsoredRailReadiness"
import {
  detectionCadence,
  registrationDetection,
  registrationHeal,
  registrationRederive,
  registrationRefunds,
  sponsoredRail,
} from "../../../src/features/registration/registrationTasks"
import type { WebDetectionDeps } from "../../../src/features/registration/webRegistration"
import { sessionTasks } from "../../../src/app/sessionTasks"
import { openSession, type SessionCore } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { testPage } from "../../support/page"
import { pendingRecord } from "../../support/registrationFixtures"
import { seedBootConfig } from "../../support/seedBootConfig"
import {
  fakeClock,
  flush,
  later,
  onceSteps,
  periodicSteps,
  sessions,
  table,
  type Step,
} from "../../../../front-core/test/engine/taskTable"

beforeAll(seedBootConfig)
fakeClock()
const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

function harness(after: () => Promise<boolean> = async () => true) {
  const h = sessions(startRuntime, { after, reached: () => false })
  ends.push(h.end)
  return h
}

/** A task with no needs, run every `every` ms while visible. */
const visibleSteps = (h: ReturnType<typeof harness>, every: number): Step[] => [
  ["start", h.start, 0, 1],
  ["visible", () => {}, every, 2],
  ["hidden", h.hide, 4 * every, 2],
  ["show", h.show, 0, 3],
  ["stop", h.stop, 4 * every, 3],
  ["restart", h.start, 0, 4],
]

const view = (records: PendingRegistrationRecord[]) =>
  memoryStore({ records, loaded: true, failed: false })
const funded = { fundedAt: 1 }

describe("detectionCadence", () => {
  it.each([
    ["a funded record", pendingRecord(funded), 0, 5_000],
    ["an unfunded one", pendingRecord(), 0, 45_000],
    ["an escalated one", pendingRecord({ ...funded, retries: 99 }), 0, 45_000],
    ["no record", null, 0, 45_000],
    ["a tick asking for longer", pendingRecord(funded), 30_000, 30_000],
  ])("waits for %s", (_label, record, nextMs, wait) => {
    expect(detectionCadence(record, nextMs)).toBe(wait)
  })
})

describe("registrationDetection", () => {
  function detection(records: PendingRegistrationRecord[] = [pendingRecord()]) {
    const h = harness()
    const registrations = view(records)
    const reads = later<WebDetectionDeps>("registrationReads")
    const demand = vi.fn()
    const tick = vi.fn(async () => ({ outcome: "pending" as const, nextMs: 0 }))
    reads.ready({} as WebDetectionDeps)
    h.tasks.push(
      registrationDetection({ view: registrations.readonly }, { ...reads.resource, demand }, tick),
    )
    return { h, registrations, demand, tick }
  }

  it("ticks every 45 s while a record waits on a deposit, and pauses while hidden", async () => {
    const d = detection()
    await table(visibleSteps(d.h, 45_000), () => d.tick.mock.calls.length)
  })

  it("reads nothing while no record is open, and ticks once one is", async () => {
    const d = detection([])
    d.h.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(d.demand).not.toHaveBeenCalled()
    expect(d.tick).not.toHaveBeenCalled()
    d.registrations.set({ records: [pendingRecord()], loaded: true, failed: false })
    await vi.advanceTimersByTimeAsync(45_000)
    expect(d.demand).toHaveBeenCalled()
    expect(d.tick).toHaveBeenCalledTimes(1)
  })

  it("backs off 30 s after a failed tick, inside its 45 s cadence", async () => {
    const d = detection()
    d.tick.mockRejectedValueOnce(new Error("rpc"))
    d.h.start()
    await flush()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(d.tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(d.tick).toHaveBeenCalledTimes(2)
  })
})

describe("a session's detection", () => {
  it("runs at once when a record opens, and not for a change to an open one", async () => {
    let runs = 0
    const probe = task("registrationDetection", {
      needs: {},
      every: "once",
      run: async () => void runs++,
    })
    const features = (core: SessionCore) => {
      const real = sessionTasks(core)
      return { ...real, tasks: [probe], named: { ...real.named, registrationDetection: probe } }
    }
    const deps = pageSessionDeps(testPage())({ id: "a", prefix: "a." })
    const own = openSession(
      Object.assign(deps, { database: openDatabase(memoryBackend()), features }),
    )
    ends.push(own.close)
    await own.registrations.ready
    await flush()
    expect(runs).toBe(1)
    const { phase, broadcast, retries, startTime, ...record } = pendingRecord()
    void [phase, broadcast, retries, startTime]
    await own.registrations.start({ type: "started", record })
    await flush()
    expect(runs).toBe(2)
    await own.registrations.apply(record.sipaAddress, { type: "funded" })
    await flush()
    expect(runs).toBe(2)
  })
})

describe("the seeding tasks", () => {
  const WALLET = { networkId: "0xnet" } as ObsidionWallet
  const ALICE = { value: { handle: "alice", address: "0xa1", claimedAt: 1 }, loaded: true }
  function seeding(
    factory: typeof registrationRederive | typeof registrationHeal,
    after?: () => Promise<boolean>,
  ) {
    const h = harness(after)
    const wallet = later<ObsidionWallet>("wallet")
    const identity = memoryStore<IdentityView>({ ...ALICE, failed: false })
    const secret = vi.fn(async (): Promise<Fr | undefined> => Fr.ONE)
    const own = { identity, auth: { getSecretKey: secret } } as never
    const work = vi.fn(async () => 0)
    h.tasks.push(factory({ wallet: wallet.resource }, own, work))
    return { h, ready: () => wallet.ready(WALLET), identity, secret, work }
  }
  const FACTORIES = [
    ["registrationRederive", registrationRederive],
    ["registrationHeal", registrationHeal],
  ] as const

  it.each(FACTORIES)("%s runs once per session, once the wallet is ready", async (_n, factory) => {
    const s = seeding(factory)
    await table(onceSteps(s.h, s.ready), () => s.work.mock.calls.length)
  })

  it.each(FACTORIES)("%s waits for its milestones", async (_n, factory) => {
    let reach!: () => void
    const s = seeding(factory, () => new Promise((resolve) => (reach = () => resolve(true))))
    s.ready()
    s.h.start()
    await flush()
    expect(s.work).not.toHaveBeenCalled()
    reach()
    await flush()
    expect(s.work).toHaveBeenCalledTimes(1)
  })

  it.each(FACTORIES)("%s backs off without a name or a secret", async (_n, factory) => {
    const s = seeding(factory)
    s.secret.mockResolvedValueOnce(undefined)
    s.identity.set({ value: null, loaded: true, failed: false })
    s.ready()
    s.h.start()
    await flush()
    expect(s.work).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.work).not.toHaveBeenCalled()
    s.identity.set({ ...ALICE, failed: false })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(s.work).toHaveBeenCalledTimes(1)
  })
})

describe("registrationRefunds", () => {
  function refunds(records = [pendingRecord()]) {
    const h = harness()
    const reconcile = vi.fn(async () => {})
    h.tasks.push(
      registrationRefunds({
        registrations: { view: view(records).readonly },
        sipaDeposits: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
        recovery: { reconcile },
      }),
    )
    return { h, reconcile }
  }

  it("reconciles each record every 15 s while visible", async () => {
    const r = refunds([pendingRecord(), pendingRecord({ sipaAddress: "0xc4" })])
    await table(visibleSteps(r.h, 15_000), () => r.reconcile.mock.calls.length / 2)
  })

  it("backs off, doubling, while a reconcile fails", async () => {
    const r = refunds()
    r.reconcile.mockRejectedValue(new Error("rpc"))
    r.h.start()
    await flush()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(r.reconcile).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(r.reconcile).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.reconcile).toHaveBeenCalledTimes(3)
  })
})

describe("sponsoredRail", () => {
  const MESSAGE: RegistrationPending = { pending: "message" }
  const IMPORT: RegistrationPending = { pending: "import", messageHash: Fr.ONE }
  function rail() {
    const read = vi.fn<typeof sponsoredRailPending>(async () => MESSAGE)
    const h = harness()
    const account = later<ObsidionAccount>("account")
    const railPending = memoryStore<RailPending>(undefined)
    const imported = vi.fn<typeof waitForRegistrationMessage>(() => new Promise(() => {}))
    const needs = {
      wallet: fixed("wallet", { node: {} } as ObsidionWallet),
      account: account.resource,
      contractService: fixed("contractService", {} as ContractService),
    }
    h.tasks.push(sponsoredRail(needs, railPending, { read, imported }))
    const ready = () => account.ready({} as ObsidionAccount)
    return { h, account, railPending, read, imported, ready }
  }

  it("asks every 12 s while pending, and pauses while hidden", async () => {
    const r = rail()
    await table(periodicSteps(r.h, r.ready, 12_000), () => r.read.mock.calls.length)
    expect(r.railPending.get()).toEqual(MESSAGE)
  })

  it("stops asking once the account can ride the rail", async () => {
    const r = rail()
    r.read.mockResolvedValueOnce(MESSAGE).mockResolvedValue(false)
    r.ready()
    r.h.start()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(r.railPending.get()).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.read).toHaveBeenCalledTimes(2)
  })

  it("keeps a read that cannot answer as read-error", async () => {
    const r = rail()
    r.read.mockImplementation(sponsoredRailPending)
    r.ready()
    r.h.start()
    await flush()
    expect(r.railPending.get()).toEqual({ pending: "read-error" })
  })

  it("asks again once the message imports, and ends its wait with the run", async () => {
    const r = rail()
    r.read.mockResolvedValue(IMPORT)
    let imported!: () => void
    r.imported.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (imported = () => resolve(true))),
    )
    r.ready()
    r.h.start()
    await flush()
    expect(r.read).toHaveBeenCalledTimes(1)
    imported()
    await flush()
    expect(r.read).toHaveBeenCalledTimes(2)
    // The second wait never ends on its own: losing the account ends it.
    r.account.lose()
    r.ready()
    await flush()
    expect(r.read).toHaveBeenCalledTimes(3)
  })
})
