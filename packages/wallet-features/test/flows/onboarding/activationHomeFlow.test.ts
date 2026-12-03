/**
 * Home's deposit step: the sheet request goes with Home's route and with a registration Home can
 * show; however it is asked for, the tag is made final, and a lapsed quote's failed re-sign drops
 * it and is reported.
 */
import { describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  type PendingRegistrationRecord,
  type RegistrationAskFacts,
} from "@obsidion/front-core/headless"
import { openActivationHomeFlow } from "../../../src/flows/onboarding/activationHomeFlow"
import {
  openRegistration,
  registrationGone,
  registrationTagConfirmed,
  type OpenRegistrationReads,
} from "../../../src/flows/registration/openRegistration"
import {
  backupOverClaimOwed,
  selectBackupOverClaim,
} from "../../../src/flows/registration/backupOverClaim"

const RIVER = { value: { handle: "river", address: "0xriver", claimedAt: 0 }, loaded: true }
const record = {
  tag: "river",
  l2Address: "0xriver",
  account: "0xaccount",
  sipaAddress: "0xsipa",
  phase: "awaiting_deposit",
  startTime: 1,
  broadcast: true,
} as unknown as PendingRegistrationRecord

const reads = (
  registrations: { records: PendingRegistrationRecord[]; loaded: boolean; failed: boolean },
  identity: unknown = RIVER,
) =>
  ({
    identity: memoryStore(identity).readonly,
    registrations: { view: memoryStore(registrations).readonly },
    sipaDeposits: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
  } as unknown as OpenRegistrationReads)

describe("registrationGone", () => {
  it.each([
    ["false while the records load", { records: [], loaded: false, failed: false }, RIVER, false],
    [
      "false before the wallet is entered",
      { records: [], loaded: true, failed: false },
      { value: null },
      false,
    ],
    [
      "false for an open registration",
      { records: [record], loaded: true, failed: false },
      RIVER,
      false,
    ],
    ["true once none is open", { records: [], loaded: true, failed: false }, RIVER, true],
    [
      "true while the records can't be read",
      { records: [], loaded: false, failed: true },
      RIVER,
      true,
    ],
  ])("is %s", (_, registrations, identity, gone) => {
    const store = registrationGone(reads(registrations, identity))
    const stop = store.subscribe(() => {})
    expect(store.get()).toBe(gone)
    stop()
  })
})

/**
 * The flow over a page whose request starts as `asked`, for a session with no account to sign with
 * whose open registration is `held`. Confirming a tag marks its record.
 */
function open(
  asked = true,
  path = "/",
  held: PendingRegistrationRecord[] = [],
  ask = memoryStore<RegistrationAskFacts | null>(null),
  clock = { now: 2_000_000 },
) {
  const request = memoryStore(asked)
  const gone = memoryStore(false)
  const report = vi.fn()
  const at = { path }
  const registrations = memoryStore({ records: held, loaded: true, failed: false })
  const session = {
    account: null,
    identity: memoryStore(RIVER).readonly,
    registrations: { view: registrations.readonly },
    registrationAsk: ask.readonly,
    confirmTag: async (confirmed: PendingRegistrationRecord) =>
      registrations.set({
        ...registrations.get(),
        records: registrations
          .get()
          .records.map((r) =>
            r.sipaAddress === confirmed.sipaAddress ? { ...r, tagConfirmed: true } : r,
          ),
      }),
    sipaDeposits: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
  }
  const flow = openActivationHomeFlow({
    session: session as never,
    front: {} as never,
    asked: request,
    gone: gone.readonly,
    path: () => at.path,
    now: () => clock.now,
    report,
  })
  return { flow, request, gone, report, at, session }
}

describe("Home's deposit step", () => {
  it("drops the request when Home leaves for another route", () => {
    const { flow, request, at } = open()
    const home = new AbortController()
    flow.start(home.signal)
    at.path = "/activity"
    home.abort()
    expect(request.get()).toBe(false)
  })

  it("keeps the request the signup made when StrictMode aborts the first start on Home", () => {
    const { flow, request } = open()
    const first = new AbortController()
    flow.start(first.signal)
    first.abort()
    flow.start(new AbortController().signal)
    expect(request.get()).toBe(true)
  })

  it("drops the request once Home has no registration to show its sheet for", () => {
    const { flow, request, gone } = open()
    flow.start(new AbortController().signal)
    expect(request.get()).toBe(true)
    gone.set(true)
    expect(request.get()).toBe(false)
  })

  const chosen = { ...record, route: "paid", broadcast: false } as PendingRegistrationRecord
  const finalIn = (session: unknown) =>
    registrationTagConfirmed(session as never, openRegistration(session as never)!.record!)

  it("makes the tag final when a signup hands Home the sheet open", async () => {
    const { flow, session } = open(true, "/", [chosen])
    expect(finalIn(session)).toBe(false)
    flow.start(new AbortController().signal)
    await vi.waitFor(() => expect(finalIn(session)).toBe(true))
  })

  it("leaves the tag open on a Home mount no signup handed the sheet", async () => {
    const { flow, session } = open(false, "/", [chosen])
    flow.start(new AbortController().signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(finalIn(session)).toBe(false)
  })

  it.each([
    ["Activate", (flow: { activate(): void }) => flow.activate()],
    [
      "any other way in, such as Home's Deposit or /claim",
      (_: unknown, request: { set(on: boolean): void }) => request.set(true),
    ],
  ])("makes the tag final when %s asks for the sheet", async (_, ask) => {
    const { flow, request, session } = open(false, "/", [chosen])
    flow.start(new AbortController().signal)
    ask(flow, request)
    await vi.waitFor(() => expect(finalIn(session)).toBe(true))
  })

  it("leaves the tag open while registrations are paused, and makes it final once they resume", async () => {
    // A claim signed without a schedule, which the deployment prices: null while it prices none.
    const unpriced = { ...chosen, terms: { deadline: 3_000 } } as PendingRegistrationRecord
    const facts = (chainSchedule: RegistrationAskFacts["chainSchedule"]) =>
      ({ record: unpriced, terms: unpriced.terms, chainSchedule } as RegistrationAskFacts)
    const ask = memoryStore<RegistrationAskFacts | null>(facts(null))
    const { flow, session } = open(true, "/", [unpriced], ask)
    flow.start(new AbortController().signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(finalIn(session)).toBe(false)
    ask.set(facts({ min: 1n, fee: 1n }))
    await vi.waitFor(() => expect(finalIn(session)).toBe(true))
  })

  const quoted = (deadline: number) =>
    ({ ...record, terms: { deadline } } as unknown as PendingRegistrationRecord)

  it("asks for the sheet at once for a live quote", async () => {
    const { flow, request, report } = open(false, "/", [quoted(3_000)])
    flow.start(new AbortController().signal)
    flow.activate()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(request.get()).toBe(true)
    expect(flow.state.get()).toEqual({ renewing: false })
    expect(report).not.toHaveBeenCalled()
  })

  it("signs a quote again when it lapses while the sheet shows", async () => {
    const live = quoted(3_000)
    const ask = memoryStore<RegistrationAskFacts | null>({
      record: live,
      terms: live.terms,
      chainSchedule: undefined,
    } as unknown as RegistrationAskFacts)
    const clock = { now: 2_000_000 }
    const { flow, report } = open(true, "/", [live], ask, clock)
    flow.start(new AbortController().signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(flow.state.get()).toEqual({ renewing: false })
    clock.now = 4_000_000
    ask.set(null)
    await vi.waitFor(() => expect(flow.state.get()).toEqual({ renewing: false, outcome: "failed" }))
    expect(report).toHaveBeenCalledOnce()
  })

  it.each([
    ["Activate asks for the sheet", false],
    ["a signup or sign-in hands the sheet over open", true],
  ])(
    "drops the request and reports a lapsed quote it can't sign again when %s",
    async (_, handed) => {
      const { flow, request, report } = open(handed, "/", [quoted(1_000)])
      flow.start(new AbortController().signal)
      if (!handed) flow.activate()
      await vi.waitFor(() =>
        expect(flow.state.get()).toEqual({ renewing: false, outcome: "failed" }),
      )
      expect(request.get()).toBe(false)
      expect(report).toHaveBeenCalledOnce()
    },
  )
})

const openOf = (held: PendingRegistrationRecord) =>
  openRegistration(reads({ records: [held], loaded: true, failed: false }))

describe("selectBackupOverClaim", () => {
  it.each([
    ["nothing with no registration", null, false, undefined],
    ["add while the tag can change", openOf(record), false, "add"],
    ["later once the tag is final", openOf(record), true, "later"],
    ["later once the address holds funds", openOf({ ...record, fundedAt: 5 }), false, "later"],
  ] as const)("offers %s", (_, open, confirmed, offer) => {
    expect(selectBackupOverClaim(open, confirmed)).toBe(offer)
  })
})

describe("backupOverClaimOwed", () => {
  const session = (backupAt: string | undefined) =>
    ({
      device: memoryStore({ passkeyMap: "map" }).readonly,
      page: {
        config: { rpId: "rp" },
        platform: {
          identityMap: {
            accountBackupFor: (_map: string, _rp: string, address: string) =>
              address === backupAt ? { credentialId: "backup" } : undefined,
          },
        },
      },
    } as never)
  const account = (address: string) =>
    ({ getAddress: () => ({ toString: () => address }) } as never)

  it.each([
    ["owed when the account left for a set this device backs up", "0xtwo", "0xtwo", record, true],
    ["not while the account is at the record's address", "0xriver", "0xriver", record, false],
    ["not for a set this device holds no backup of", "0xtwo", undefined, record, false],
    ["not once the address holds funds", "0xtwo", "0xtwo", { ...record, fundedAt: 5 }, false],
  ] as const)("is %s", (_, at, backupAt, held, owed) => {
    const open = openOf(held as PendingRegistrationRecord)
    expect(open).not.toBeNull()
    expect(backupOverClaimOwed(session(backupAt), open!, account(at))).toBe(owed)
  })
})
