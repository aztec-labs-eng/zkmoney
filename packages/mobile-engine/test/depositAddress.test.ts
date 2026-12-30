// The app is handed a deposit address only once the relayer was told of it: its broadcast landed.
import { createPace } from "@obsidion/core/cadence"
import { deploymentOfTuples } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  broadcastJobs,
  createClock,
  createSipaDeposits,
  memoryBackend,
  memoryStore,
  nextBroadcast,
  openDatabase,
  type PendingRegistrationRecord,
  type RegistrationPending,
  type Session,
  type SipaDepositEvent,
  type SipaDepositFields,
  type SipaDeposits,
} from "@obsidion/front-core/headless"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { encodeAbiParameters, getAddress, type Address, type Hex } from "viem"
import { sepolia } from "viem/chains"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openDeposits } from "../src/app/deposits"
import { createLifecycle } from "../src/app/lifecycle"

const NOW = Date.parse("2026-12-28T17:00:00Z")
const ME: Hex = `0x${"a1".repeat(32)}`
const DAI: Address = `0x${"d4".repeat(20)}`
const PORTAL: Address = `0x${"a0".repeat(20)}`
const WETH: Address = `0x${"e7".repeat(20)}`
const FACTORY: Address = `0x${"f0".repeat(20)}`
const TABLE: Address = `0x${"fb".repeat(20)}`
const NEW = getAddress(`0x${"c1".repeat(20)}`)
const SECOND = getAddress(`0x${"c4".repeat(20)}`)
const EARLIER = getAddress(`0x${"c2".repeat(20)}`)
const SIGN_UP = getAddress(`0x${"c3".repeat(20)}`)

const TUPLE = {
  version: "v6",
  rollupVersion: "7",
  portal: PORTAL,
  forwardingTable: TABLE,
  sipaFactory: FACTORY,
  token: DAI,
  underlying: DAI,
  feeToken: DAI,
  l2Token: `0x${"0c".repeat(32)}`,
} as unknown as OxideEnvTuple

/** Ethereum: DAI's forwarding row, and its portal's cap. */
const l1 = async (_url: unknown, init?: RequestInit) => {
  const answer = ({ id, params }: { id: number; params: [{ to: string }] }) => ({
    jsonrpc: "2.0",
    id,
    result:
      params[0].to.toLowerCase() === TABLE
        ? encodeAbiParameters(
            [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }],
            [PORTAL, PORTAL, 0n, 5n * 10n ** 17n],
          )
        : encodeAbiParameters([{ type: "uint256" }], [5_166n * 10n ** 18n]),
  })
  const asked = JSON.parse(String(init?.body))
  return Response.json(Array.isArray(asked) ? asked.map(answer) : answer(asked))
}

const reads = <T>(value: T) => ({ read: async () => value })

const fields = (sipaAddress: Address): SipaDepositFields =>
  ({
    sipaAddress,
    phase: "resolved",
    origin: {
      protocol: "account",
      rollupVersion: "7",
      sipaFactory: FACTORY,
      forwardingTable: TABLE,
    },
    recipientL2Address: ME,
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "",
    l1ChainId: sepolia.id,
    networkId: "net",
    tokenAddress: DAI,
    tokenSymbol: "DAI",
    amountAtomic: "0",
    startTime: NOW,
  } as unknown as SipaDepositFields)

/** The address saved with the broadcast it owes, as a hand-out saves it. */
const hand = (store: SipaDeposits, address: Address, shownAt = NOW) =>
  store.applyAll([
    [address, { type: "derived", fields: { ...fields(address), startTime: shownAt } }],
    [
      address,
      {
        type: "broadcastOwed",
        address,
        owed: { kind: "deposit", shownAt, source: { type: "slot" } },
        at: shownAt,
      },
    ],
  ])

const PROVING: SipaDepositEvent = { type: "broadcastProving", operationId: "op" }
const SENT: SipaDepositEvent = { type: "broadcastSent", tokens: [DAI] }
const LANDED: SipaDepositEvent = { type: "broadcastLanded" }
const FAILED: SipaDepositEvent = {
  type: "broadcastFailed",
  failure: { code: "deposit.broadcastDropped" },
  at: NOW,
}
/** Funds reached the address, and the relayer sweeps them. */
const PAID: SipaDepositEvent = {
  type: "observed",
  fields: { phase: "sweeping", amountAtomic: "5000000000000000000000" },
}
/** An attempt that could not run yet, put off to `until`. */
const putOff = (
  until: number,
  wait?: "registration" | "unlock" | "balanceMove",
): SipaDepositEvent => ({ type: "broadcastDeferred", until, wait })
const REGISTERING = putOff(NOW + 30_000, "registration")

/**
 * The account's deposits. It derives `NEW`, then `SECOND`. Waking the broadcasts starts the next one
 * due. `move` gives its registration another address, `price` says what it asks for or nothing, and
 * after `include` the node says a block holds the broadcast it was sent.
 */
function account({ registration }: { registration?: Partial<PendingRegistrationRecord> } = {}) {
  const store = createSipaDeposits({
    db: openDatabase(memoryBackend()),
    account: true,
    now: () => NOW,
  })
  const deployment = deploymentOfTuples([TUPLE])
  const [bridge] = deployment.bridges
  const record = registration && {
    account: FACTORY,
    tag: "leo",
    l2Address: ME,
    sipaAddress: SIGN_UP,
    fee: "1000000000000000000",
    broadcast: false,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: NOW,
    ...registration,
  }
  const set = <T>(records: readonly T[]) => ({
    records,
    loaded: true,
    failed: false,
    hydrated: true,
  })
  const asked = (known: typeof record) =>
    known ? { record: known, terms: null, deposit: undefined, published: true } : null
  const registrations = memoryStore(set(record ? [record] : []))
  const registrationAsk = memoryStore(asked(record))
  const operations = memoryStore(set<{ operationId: string; txHash: string }>([]))
  const derived = [NEW, SECOND]
  /** Each time the page told the app its work began, true, and that the last of it ended. */
  const holds: boolean[] = []
  const lifecycle = createLifecycle(createPace(), (held) => holds.push(held))
  const session = {
    sipaDeposits: store,
    sipaPipeline: { observedAt: memoryStore(NOW).readonly },
    sipaAddresses: {
      async depositAddress() {
        const address = derived.shift()!
        await hand(store, address)
        return { address, name: "leo" }
      },
    },
    railPending: memoryStore<{ status: "ready"; value: RegistrationPending }>({
      status: "ready",
      value: { pending: "message" },
    }).readonly,
    wakeBroadcasts: () => {
      const due = nextBroadcast(broadcastJobs(store.view.get().records), NOW)
      if (due?.state === "queued") void store.apply(due.address, PROVING)
    },
    // Until `include`, no hash is known for a broadcast that was sent.
    operations: { view: operations.readonly },
    wallet: {
      ready: async () => ({
        node: {
          getL1Constants: async () => GRID,
          getTxReceipt: async () => ({ status: TxStatus.PROPOSED, blockNumber: 42 }),
        },
      }),
    },
    identity: memoryStore({
      value: { handle: "leo", address: ME, claimedAt: 1 },
      loaded: true,
      failed: false,
    }).readonly,
    registrations: { view: registrations.readonly },
    withdrawals: { list: memoryStore(set([])).readonly },
    registrationAsk: registrationAsk.readonly,
    owedRegistration: memoryStore(record ? { record, needsCheck: false } : null).readonly,
    page: {
      now: () => NOW,
      visible: lifecycle.visible,
      seconds: createClock(1_000, () => Date.now()),
      platform: { registrationAsks: { admissionRules: { askedTotal: () => 10n * 10n ** 18n } } },
      config: {
        l1Chain: sepolia,
        l1ChainId: sepolia.id,
        l1RpcUrl: "http://ethereum.test",
        assets: [{ portal: PORTAL, symbol: "DAI" }],
        portals: { main: [PORTAL] },
      },
      chain: {
        oxideTuple: reads(TUPLE),
        oxideDeployment: reads({ deployment, pinned: bridge }),
        deploymentTable: reads({
          deployment,
          rows: [
            { bridge, intents: { deposit: { sweepTip: 1n, beneficiaryFee: 0n } }, txAmountCap: 1n },
          ],
        }),
        tokenMetadata: () => reads({ symbol: "DAI", decimals: 18 }),
        sipaDeploymentTable: () => session.page.chain.deploymentTable,
      },
    },
  } as unknown as Session
  const deposits = openDeposits(session, "leo", ME, lifecycle.backgroundWork)
  const move = (sipaAddress: Address) => {
    const moved = record && { ...record, sipaAddress }
    registrations.set(set(moved ? [moved] : []))
    registrationAsk.set(asked(moved))
  }
  const price = (known: boolean) => registrationAsk.set(asked(known ? record : undefined))
  const include = () =>
    operations.set(set([{ operationId: "op", txHash: `0x${"5".padStart(64, "0")}` }]))
  /** The forwarding table routes `underlying` from now on. */
  const route = async (underlying: Address) => {
    const table = await session.page.chain.deploymentTable.read()
    const [row] = table.rows
    Object.assign(table, { rows: [...table.rows, { ...row, bridge: { ...bridge, underlying } }] })
  }
  return { store, move, price, include, route, holds, lifecycle, ask: () => deposits.address(DAI) }
}
const GRID = { l1GenesisTime: 0n, slotDuration: 72 }

/** What an ask answered so far. */
function follow(asked: Promise<{ address: string }>) {
  const seen: { address?: string; code?: string } = {}
  void asked.then(
    ({ address }) => (seen.address = address),
    (error) => (seen.code = error.code),
  )
  return seen
}
const settle = () => vi.advanceTimersByTimeAsync(1_000)
/** The attempt under way fails, and the one that follows it. */
async function failTwice(store: SipaDeposits, address: Address) {
  await store.apply(address, FAILED)
  await vi.advanceTimersByTimeAsync(6_000)
  await store.apply(address, FAILED)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.stubGlobal("fetch", l1)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("a deposit address", () => {
  it("shows once its broadcast landed, and at no step before", async () => {
    const { store, ask } = account()
    const seen = follow(ask())
    await settle()
    expect((await store.get(NEW))?.broadcast?.state).toBe("proving")
    expect(seen).toEqual({})
    await store.apply(NEW, SENT)
    await settle()
    expect(seen).toEqual({})
    await store.apply(NEW, LANDED)
    await settle()
    expect(seen).toEqual({ address: NEW })
  })

  it.each([
    ["queued", []],
    ["proving", [PROVING]],
    ["sent", [PROVING, SENT]],
  ])("asked for again while its broadcast is %s, waits for that one", async (_, events) => {
    const { store, ask } = account()
    await hand(store, EARLIER)
    for (const event of events) await store.apply(EARLIER, event)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    await store.apply(EARLIER, LANDED)
    await settle()
    expect(seen).toEqual({ address: EARLIER })
    expect(await store.get(NEW)).toBeUndefined()
  })

  it("announced before shows again at once, ahead of a newer one still owed", async () => {
    const { store, ask } = account()
    await hand(store, EARLIER, NOW - 60_000)
    for (const event of [PROVING, SENT, LANDED]) await store.apply(EARLIER, event)
    await hand(store, NEW)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({ address: EARLIER })
  })

  it.each([
    { was: "landed", events: [PROVING, SENT, LANDED] },
    { was: "sent", events: [PROVING, SENT] },
  ])("gives way to a new one when the table took a token after its broadcast $was", async (its) => {
    const { store, ask, route } = account()
    await hand(store, EARLIER)
    for (const event of its.events) await store.apply(EARLIER, event)
    await route(WETH)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    for (const event of [SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    expect(seen).toEqual({ address: NEW })
  })

  it("shows again at once when its coin is opened a second time, after a trip out of the app", async () => {
    const { store, ask, holds, lifecycle } = account()
    const first = follow(ask())
    await settle()
    for (const event of [SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    lifecycle.hear("background")
    await vi.advanceTimersByTimeAsync(60_000)
    lifecycle.hear("foreground")
    const second = follow(ask())
    await settle()
    expect([first, second]).toEqual([{ address: NEW }, { address: NEW }])
    expect(await store.get(SECOND)).toBeUndefined()
    expect(holds).toEqual([true, false])
  })

  it("gives way to a new one, announced on its own, once it was paid", async () => {
    const { store, ask } = account()
    follow(ask())
    await settle()
    for (const event of [SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    await store.apply(NEW, PAID)
    const second = follow(ask())
    await settle()
    expect(second).toEqual({})
    for (const event of [SENT, LANDED]) await store.apply(SECOND, event)
    await settle()
    expect(second).toEqual({ address: SECOND })
  })

  it("gives way to a new one when its broadcast landed with its tokens unrecorded", async () => {
    const { store, ask } = account()
    await hand(store, EARLIER)
    await store.apply(EARLIER, LANDED)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    for (const event of [SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    expect(seen).toEqual({ address: NEW })
  })

  it("fails when its broadcast does, and asking again runs that broadcast at once", async () => {
    const { store, ask } = account()
    const first = follow(ask())
    await settle()
    await failTwice(store, NEW)
    expect(first).toEqual({ code: "deposit.broadcastDropped" })

    const second = follow(ask())
    await settle()
    expect(second).toEqual({})
    expect((await store.get(NEW))?.broadcast?.state).toBe("proving")
    await store.apply(NEW, SENT)
    await store.apply(NEW, LANDED)
    await settle()
    expect(second).toEqual({ address: NEW })
  })

  it.each([undefined, "unlock", "balanceMove"] as const)(
    "fails when its broadcast is put off for later (%s), rather than wait without end",
    async (wait) => {
      const { store, ask } = account()
      const seen = follow(ask())
      await settle()
      await store.apply(NEW, putOff(NOW + 30_000, wait))
      await settle()
      expect(seen).toEqual({ code: "deposit.broadcastFailed" })
    },
  )

  it("never shows once nothing will announce it", async () => {
    const { store, ask } = account()
    const seen = follow(ask())
    await settle()
    await store.apply(NEW, { type: "broadcastAbandoned" })
    await settle()
    expect(seen).toEqual({ code: "deposit.addressUnpublished" })
  })

  it("waits its turn behind a payment, whose end is not known", async () => {
    const { store, ask, holds } = account()
    const seen = follow(ask())
    await settle()
    await store.apply(NEW, putOff(NOW))
    await settle()
    expect(seen).toEqual({})
    expect(holds).toEqual([true])
    for (const event of [PROVING, SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    expect(seen).toEqual({ address: NEW })
  })

  it("fails after two minutes, and asking again joins the broadcast still under way", async () => {
    const { store, ask } = account()
    const first = follow(ask())
    await settle()
    for (const event of [PROVING, SENT]) await store.apply(NEW, event)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(first).toEqual({ code: "deposit.broadcastFailed" })

    const second = follow(ask())
    await settle()
    expect(second).toEqual({})
    await store.apply(NEW, LANDED)
    await settle()
    expect(second).toEqual({ address: NEW })
  })

  it("is refused while the account's @tag registers, and comes once it has", async () => {
    const { store, ask } = account()
    const first = follow(ask())
    await settle()
    await store.apply(NEW, REGISTERING)
    await settle()
    expect(first).toEqual({ code: "registration.pending" })

    const second = follow(ask())
    await settle()
    expect(second).toEqual({})
    await store.apply(NEW, PROVING)
    await store.apply(NEW, LANDED)
    await settle()
    expect(second).toEqual({ address: NEW })
  })
})

const oweSignUp = (store: SipaDeposits) =>
  store.oweBroadcast(SIGN_UP, {
    kind: "registration",
    source: { type: "registration", account: FACTORY },
  })

describe("background time for a deposit address", () => {
  it.each([
    { which: "a new one", address: NEW, given: () => account() },
    {
      which: "one shown again",
      address: EARLIER,
      given: () => account(),
      owed: (store: SipaDeposits) => hand(store, EARLIER),
    },
    {
      which: "a sign-up's",
      address: SIGN_UP,
      given: () => account({ registration: {} }),
      owed: oweSignUp,
    },
  ])("is held for $which until its broadcast landed", async ({ address, given, owed }) => {
    const { store, ask, holds, lifecycle } = given()
    await owed?.(store)
    const seen = follow(ask())
    await settle()
    expect((await store.get(address))?.broadcast?.state).toBe("proving")
    expect(lifecycle.busy.get()).toEqual({ work: ["depositAddress"] })
    expect(holds).toEqual([true])
    await store.apply(address, SENT)
    await settle()
    expect(seen).toEqual({})
    expect(holds).toEqual([true])
    await store.apply(address, LANDED)
    await settle()
    expect(seen).toEqual({ address })
    expect(lifecycle.busy.get()).toBeUndefined()
    expect(holds).toEqual([true, false])
  })

  it.each([
    { ends: "its broadcast fails", end: (store: SipaDeposits) => failTwice(store, NEW) },
    {
      ends: "its broadcast is put off",
      end: (store: SipaDeposits) => store.apply(NEW, putOff(NOW + 30_000)),
    },
    { ends: "two minutes pass", end: () => vi.advanceTimersByTimeAsync(120_000) },
  ])("is given back when $ends first", async ({ end }) => {
    const { store, ask, holds } = account()
    const seen = follow(ask())
    await settle()
    expect(holds).toEqual([true])
    await end(store)
    await settle()
    expect(seen.code).toBeDefined()
    expect(holds).toEqual([true, false])
  })

  it("is held from the start, while another broadcast runs first", async () => {
    const { store, ask, holds } = account()
    await oweSignUp(store)
    await store.apply(SIGN_UP, PROVING)
    follow(ask())
    await settle()
    expect((await store.get(NEW))?.broadcast?.state).toBe("queued")
    expect(holds).toEqual([true])
  })

  it("isn't asked for an address already announced", async () => {
    const { store, ask, holds } = account()
    await hand(store, EARLIER)
    for (const event of [PROVING, SENT, LANDED]) await store.apply(EARLIER, event)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({ address: EARLIER })
    expect(holds).toEqual([])
  })

  it("that runs out leaves the wait going, and no payment reads as paused", async () => {
    const { store, ask, holds, lifecycle } = account()
    const seen = follow(ask())
    await settle()
    lifecycle.hear("background")
    lifecycle.hear("expired")
    await settle()
    expect(lifecycle.busy.get()).toEqual({ work: ["depositAddress"] })
    expect(holds).toEqual([true])
    expect(seen).toEqual({})
    lifecycle.hear("foreground")
    for (const event of [SENT, LANDED]) await store.apply(NEW, event)
    await settle()
    expect(seen).toEqual({ address: NEW })
  })
})

describe("a sign-up's deposit address", () => {
  it("shows once its broadcast landed, not when it was sent", async () => {
    const { store, ask } = account({ registration: { broadcast: true } })
    await oweSignUp(store)
    await store.apply(SIGN_UP, PROVING)
    await store.apply(SIGN_UP, SENT)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    await store.apply(SIGN_UP, LANDED)
    await settle()
    expect(seen).toEqual({ address: SIGN_UP })
  })

  it("shows once a block holds its broadcast, before the page's record of it", async () => {
    const { store, ask, include } = account({ registration: {} })
    await oweSignUp(store)
    await store.apply(SIGN_UP, PROVING)
    await store.apply(SIGN_UP, SENT)
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    include()
    await settle()
    expect(seen).toEqual({ address: SIGN_UP })
    expect((await store.get(SIGN_UP))?.broadcast?.state).toBe("sent")
  })

  it("left for days, waits for the record that prices it, however long that takes", async () => {
    const { store, ask, include, price } = account({ registration: {} })
    price(false)
    await oweSignUp(store)
    await store.apply(SIGN_UP, PROVING)
    await store.apply(SIGN_UP, SENT)
    const seen = follow(ask())
    include()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(seen).toEqual({})
    price(true)
    await store.apply(SIGN_UP, LANDED)
    await settle()
    expect(seen).toEqual({ address: SIGN_UP })
  })

  it("waits for a broadcast not owed yet, and fails when it does", async () => {
    const { store, ask } = account({ registration: {} })
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({})
    await oweSignUp(store)
    await store.apply(SIGN_UP, PROVING)
    await failTwice(store, SIGN_UP)
    expect(seen).toEqual({ code: "deposit.broadcastDropped" })
  })

  it("shows one an earlier page announced, which owes no broadcast", async () => {
    const { ask } = account({ registration: { broadcast: true } })
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({ address: SIGN_UP })
  })

  it("fails when the registration moves to another address and drops its broadcast", async () => {
    const { store, ask, move } = account({ registration: {} })
    await oweSignUp(store)
    const seen = follow(ask())
    await settle()
    move(EARLIER)
    await store.apply(SIGN_UP, { type: "broadcastAbandoned" })
    await settle()
    expect(seen).toEqual({ code: "deposit.addressUnpublished" })
  })

  it("never answers with the address the registration moved to, which nobody announced", async () => {
    const { store, ask, move } = account({ registration: {} })
    await oweSignUp(store)
    const seen = follow(ask())
    await settle()
    move(EARLIER)
    await store.apply(SIGN_UP, LANDED)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(seen).toEqual({ code: "timeout" })
  })

  it("never shows when nothing will announce it", async () => {
    const replaced = { sipaAddress: EARLIER, refunded: true, broadcastSpent: true }
    const { ask } = account({ registration: { replaced } })
    const seen = follow(ask())
    await settle()
    expect(seen).toEqual({ code: "deposit.addressUnpublished" })
  })
})
