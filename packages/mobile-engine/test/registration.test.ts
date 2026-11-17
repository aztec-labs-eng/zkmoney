// The account's registration over the page's own stores: the slice the deposit sheet draws at each
// stage, the reads it makes only while a registration is open, and its one action.
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple, RegistrationSchedule } from "@obsidion/core/types"
import {
  broadcastJob,
  createIdentity,
  createNameClaims,
  createRegistrations,
  createSipaDeposits,
  createTurn,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  startRuntime,
  createMilestones,
  createCatchUp,
  type RegistrationBroadcastPayload,
  type RegistrationEnvRead,
  type RegistrationPayloads,
  type RegistrationTerms,
} from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { openRegistration } from "../src/app/registration"

const ADDRESS: `0x${string}` = `0x${"cd".repeat(32)}`
const SIPA = "0x00000000000000000000000000000000000000c3"
const PREFIX = `obsidion.${ADDRESS}.`
const NETWORK = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ASKS = { standard: 5_000n, earned_tag: 1_000n }
/** Seconds: the claim server holds the tag until then. */
const DEADLINE = 2_000_000_000
/** A paid tag's claim, signed with its schedule. */
const SIGNED: RegistrationTerms = { deadline: DEADLINE, fee: "2", minDeposit: "3" }
const amount = (atomic: number) => ({ atomic: String(atomic), decimals: 18 })
const l1Address = (byte: string) => `0x${byte.repeat(20)}`
/** A deployment whose registration env reads, on an L1 that answers no call. */
const ENV: RegistrationEnvRead = {
  tuple: {
    registry: l1Address("11"),
    forwardingTable: l1Address("12"),
    token: l1Address("13"),
    feeToken: l1Address("14"),
  } as OxideEnvTuple,
  env: {} as RegistrationEnvRead["env"],
  publicClient: {
    readContract: () => Promise.reject(new WalletError("config.invalid", "no chain in this test")),
  } as unknown as RegistrationEnvRead["publicClient"],
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/**
 * The account's registration over memory stores, and how many times it read the chain and woke the
 * broadcasts. With a `schedule`, the deployment's pricing reads answer it, and with an `env` its
 * registration env does; without them, they fail as the chain does.
 */
function opened(
  schedule?: RegistrationSchedule,
  env?: RegistrationEnvRead,
  backend = memoryBackend(),
) {
  const database = openDatabase(backend)
  const db = database.scoped(PREFIX)
  const now = Date.now
  const visible = memoryStore(true)
  const pace = createPace()
  const query = queries({ pace, visible, now })
  const sipaDeposits = createSipaDeposits({ db, now, account: true })
  const registrations = createRegistrations({
    db,
    legacy: database,
    deposits: sipaDeposits,
    account: true,
    now,
  })
  const identity = createIdentity({ db, legacy: database, opened: () => ADDRESS })
  let chainReads = 0
  const unreachable = () => {
    chainReads++
    return Promise.reject(new WalletError("config.invalid", "no chain in this test"))
  }
  const payloads: RegistrationPayloads = new Map()
  let woken = 0
  const registration = openRegistration({
    database,
    prefix: PREFIX,
    address: ADDRESS,
    registrations,
    sipaDeposits,
    nameClaims: createNameClaims({ db }),
    identity,
    turn: createTurn(),
    page: {
      config: { accountServiceUrl: "https://account-service.test", accountServiceTestMode: false },
      chain: {
        oxideTuple: query<[], OxideEnvTuple>("oxideTuple", {
          load: env ? () => Promise.resolve(env.tuple) : unreachable,
        })(),
        oxideEnv: query<[], RegistrationEnvRead>("oxideEnv", {
          load: env ? () => Promise.resolve(env) : unreachable,
        })(),
      },
    },
    pace,
    prices: {
      sweepFee: () => (schedule ? Promise.resolve(1n) : unreachable()),
      schedule: () => (schedule ? Promise.resolve(schedule) : unreachable()),
    },
    l1: () => {
      chainReads++
      throw new WalletError("config.invalid", "no chain in this test")
    },
    query,
    asks: ASKS,
    now,
    decimalsOf: () => Promise.resolve(18),
    reportShortAsk: () => undefined,
    payloads,
    wakeBroadcasts: () => void woken++,
  })
  ends.push(registration.state.subscribe(() => undefined))
  const start = (terms: RegistrationTerms = SIGNED) =>
    registrations.start({
      type: "started",
      record: {
        account: "0x00000000000000000000000000000000000000aa",
        sipaAddress: SIPA,
        nameHash: `0x${"77".repeat(32)}`,
        l2Address: ADDRESS,
        tag: "ada",
        l1ChainId: 11155111,
        fee: "2",
        beneficiary: `0x${"aa".repeat(20)}`,
        depositToken: `0x${"bb".repeat(20)}`,
      },
      terms,
      route: "paid",
    })
  /** What reached the address, as the deposit scan records it. */
  const held = async (balance: number) => {
    await sipaDeposits.apply(SIPA, {
      type: "seeded",
      fields: {
        sipaAddress: SIPA,
        recipientL2Address: ADDRESS,
        messageSecret: `0x${"01".repeat(32)}`,
        recipientHash: `0x${"02".repeat(32)}`,
        recoveryAddress: "0x00000000000000000000000000000000000000aa",
        l1ChainId: 11155111,
        networkId: NETWORK,
        amount: "0",
        tokenSymbol: "BOLD",
        phase: "broadcast",
        startTime: Date.now(),
        intent: "registration",
      },
    })
    await sipaDeposits.apply(SIPA, { type: "observed", fields: { heldBalance: String(balance) } })
  }
  /** The sweep claimed the tag, and the deposit's credit is settling. */
  const crediting = () =>
    sipaDeposits.apply(SIPA, { type: "observed", fields: { phase: "pendingClaim" } })
  const run = () => {
    const runtime = startRuntime(registration.tasks, {
      db: openDatabase(memoryBackend()),
      milestones: createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 }),
      visible,
      pace,
      now,
      sinceLoad: () => 0,
    })
    ends.push(() => runtime.stop())
    return runtime
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  return {
    registration,
    registrations,
    sipaDeposits,
    payloads,
    identity,
    start,
    held,
    crediting,
    run,
    settle,
    chainReads: () => chainReads,
    woken: () => woken,
  }
}

describe("openRegistration", () => {
  it.each([
    {
      name: "owes the whole deposit at first",
      steps: async () => {},
      expected: {
        stage: "reserved",
        ask: { total: amount(5_000), received: amount(0), due: amount(5_000) },
        address: { address: SIPA, broadcast: { state: "queued" } },
        settled: false,
      },
    },
    {
      name: "owes the rest of a short deposit",
      steps: async (page: ReturnType<typeof opened>) => page.held(2_000),
      expected: {
        stage: "reserved",
        ask: { total: amount(5_000), received: amount(2_000), due: amount(3_000) },
        address: { address: SIPA, broadcast: { state: "queued" } },
        settled: false,
      },
    },
    {
      name: "asks for nothing once a deposit at the floor is in",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.held(5_000)
        await page.registrations.apply(SIPA, { type: "funded" })
      },
      expected: {
        stage: "received",
        address: { address: SIPA, broadcast: { state: "queued" } },
        settled: true,
      },
    },
    {
      name: "settles once the tag is the account's",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.registrations.apply(SIPA, { type: "funded" })
        await page.registrations.apply(SIPA, { type: "closed", outcome: "confirmed" })
      },
      expected: { stage: "registered", settled: true },
    },
    {
      name: "closes without the tag once someone else took it",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.registrations.apply(SIPA, { type: "closed", outcome: "taken" })
      },
      expected: { stage: "failed", settled: false },
    },
  ])("$name", async ({ steps, expected }) => {
    const page = opened()
    await page.start()
    await steps(page)
    expect(page.registration.state.get()).toEqual({
      tag: "ada",
      reservedUntil: DEADLINE * 1000,
      paused: false,
      ...expected,
    })
  })

  it.each([
    { name: "while its deposit is owed", steps: async () => {}, gates: [true, true] },
    {
      name: "once a deposit at the floor is in",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.held(5_000)
        await page.registrations.apply(SIPA, { type: "funded" })
      },
      gates: [true, false],
    },
    {
      name: "once the sweep claimed the tag",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.held(5_000)
        await page.registrations.apply(SIPA, { type: "funded" })
        await page.crediting()
      },
      gates: [false, false],
    },
    {
      name: "once the tag is the account's",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.registrations.apply(SIPA, { type: "funded" })
        await page.registrations.apply(SIPA, { type: "closed", outcome: "confirmed" })
      },
      gates: [false, false],
    },
    {
      name: "once someone else took the tag",
      steps: async (page: ReturnType<typeof opened>) => {
        await page.registrations.apply(SIPA, { type: "closed", outcome: "taken" })
      },
      gates: [false, false],
    },
  ])("gates the account's actions $name", async ({ steps, gates: [claimPending, depositOwed] }) => {
    const page = opened()
    await page.start()
    await steps(page)
    expect(page.registration.gates.get()).toEqual({ claimPending, depositOwed })
  })

  it("holds the claim until the records are read, then gates nothing with no registration", async () => {
    const page = opened()
    expect(page.registration.gates.get()).toEqual({ claimPending: true, depositOwed: false })
    ends.push(page.registration.gates.subscribe(() => undefined))
    await vi.waitFor(() => expect(page.registrations.view.get().loaded).toBe(true))
    expect(page.registration.gates.get()).toEqual({ claimPending: false, depositOwed: false })
  })

  it("keeps the claim pending while the records cannot be read", async () => {
    const backend = memoryBackend()
    backend.failing.reads = true
    const page = opened(undefined, undefined, backend)
    ends.push(page.registration.gates.subscribe(() => undefined))
    await vi.waitFor(() => expect(page.registrations.view.get().failed).toBe(true))
    expect(page.registration.gates.get()).toEqual({ claimPending: true, depositOwed: false })
  })

  it("names the account once its deposit buys the tag", async () => {
    const page = opened()
    const runtime = page.run()
    ends.push(page.identity.subscribe(() => undefined))
    await page.start()
    await page.held(5_000)
    await page.registrations.apply(SIPA, { type: "funded" })
    await Promise.all(page.registration.tasks.map((t) => runtime.wake(t)))
    await vi.waitFor(() =>
      expect(page.identity.get().value).toMatchObject({
        handle: "ada",
        address: ADDRESS,
        pending: true,
      }),
    )
  })

  it("runs the broadcasts once the entry confirms the tag, and shows where the address's stands", async () => {
    const page = opened()
    const runtime = page.run()
    await page.start()
    await page.held(5_000)
    await page.registrations.apply(SIPA, { type: "funded" })
    await Promise.all(page.registration.tasks.map((t) => runtime.wake(t)))
    await vi.waitFor(() => expect(page.woken()).toBe(1))
    const broadcast = () => page.registration.state.get()?.address?.broadcast
    expect(broadcast()).toEqual({ state: "queued" })
    const steps = [
      [{ type: "broadcastProving" }, { state: "proving" }],
      [
        { type: "broadcastFailed", failure: { code: "unknown" }, at: 0 },
        { state: "queued", failed: true },
      ],
      [{ type: "broadcastProving" }, { state: "proving" }],
      [{ type: "broadcastHash", txHash: "0x01" }, { state: "proving" }],
      [{ type: "broadcastSent", txHash: "0x01" }, { state: "sent" }],
      [{ type: "broadcastLanded" }, { state: "landed" }],
    ] as const
    for (const [event, shown] of steps) {
      await page.sipaDeposits.apply(SIPA, event)
      expect(broadcast()).toEqual(shown)
    }
  })

  it("shows an address published before its deposit record owed broadcasts as landed", async () => {
    const page = opened()
    await page.start()
    await page.held(0)
    expect(page.registration.state.get()?.address?.broadcast).toEqual({ state: "queued" })
    await page.registrations.broadcastSent(SIPA)
    expect(page.registration.state.get()?.address?.broadcast).toEqual({ state: "landed" })
  })

  it("owes the broadcast a forced tick signed, with its payload, and runs the broadcasts", async () => {
    const page = opened(undefined, ENV)
    await page.start()
    await page.held(0)
    const [record] = page.registrations.view.get().records
    const payload = { sipaAddress: SIPA } as unknown as RegistrationBroadcastPayload
    const resume = await page.registration.resumeDeps()
    await resume.oweBroadcast?.(record!, { payload, now: true })
    expect(page.payloads.get(SIPA)).toBe(payload)
    expect(broadcastJob(page.sipaDeposits.view.get().records, SIPA)).toMatchObject({
      kind: "registration",
      state: "queued",
      source: { type: "registration", account: record!.account },
    })
    expect(page.woken()).toBe(1)
  })

  it("reads the chain for an open registration alone", async () => {
    const page = opened()
    const runtime = page.run()
    const pass = () => Promise.all(page.registration.tasks.map((t) => runtime.wake(t)))
    await pass()
    expect(page.registration.state.get()).toBeUndefined()
    expect(page.chainReads()).toBe(0)
    await page.start()
    await pass()
    expect(page.chainReads()).toBeGreaterThan(0)
  })

  it("reads the deployment's schedule only for a claim signed without one", async () => {
    const page = opened()
    page.run()
    await page.start({ deadline: DEADLINE })
    await page.settle()
    expect(page.chainReads()).toBeGreaterThan(0)
    // Until the schedule is read, the claim has no price to ask.
    expect(page.registration.state.get()).toMatchObject({ stage: "reserved", paused: false })
    expect(page.registration.state.get()).not.toHaveProperty("ask")
  })

  it.each([
    {
      name: "asks for the deployment's floor when the claim was signed without a schedule",
      schedule: { min: 6_000n, fee: 2n },
      expected: {
        ask: { total: amount(6_002), received: amount(0), due: amount(6_002) },
        paused: false,
      },
    },
    {
      name: "pauses, and asks for nothing, when the deployment prices no registration",
      schedule: { min: 0n, fee: 0n },
      expected: { paused: true },
    },
  ])("$name", async ({ schedule, expected }) => {
    const page = opened(schedule)
    await page.start({ deadline: DEADLINE })
    await vi.waitFor(() =>
      expect(page.registration.state.get()).toEqual({
        tag: "ada",
        stage: "reserved",
        address: { address: SIPA, broadcast: { state: "queued" } },
        reservedUntil: DEADLINE * 1000,
        settled: false,
        ...expected,
      }),
    )
  })

  it("says why a check failed until the next check, which an open registration no longer needs", async () => {
    const page = opened()
    const runtime = page.run()
    await page.start()
    const wake = (t: Parameters<typeof runtime.wake>[0]) => runtime.wake(t)
    await expect(page.registration.act({ action: "checkAgain" }, wake)).rejects.toMatchObject({
      code: "config.invalid",
    })
    expect(page.registration.state.get()?.failure).toEqual({
      code: "config.invalid",
      detail: expect.any(String),
    })
    await page.registrations.apply(SIPA, { type: "closed", outcome: "taken" })
    expect(await page.registration.act({ action: "checkAgain" }, wake)).toBeNull()
    expect(page.registration.state.get()).not.toHaveProperty("failure")
  })
})
