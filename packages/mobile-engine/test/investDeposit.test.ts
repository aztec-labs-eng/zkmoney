import { createPace } from "@obsidion/core/cadence"
import {
  createClock,
  createSipaDeposits,
  memoryBackend,
  memoryStore,
  openDatabase,
  type DepositTokens,
  type SipaDepositEvent,
  type SipaDepositFields,
  type SipaDeposits,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  type Address,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import { openInvestDeposits } from "../src/app/investDeposit"
import { createLifecycle } from "../src/app/lifecycle"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const NOW = Date.parse("2026-12-28T17:00:00Z")
const ME: Hex = `0x${"a1".repeat(32)}`
const WETH = address("e0")
const WBTC = address("b0")
const PORTALS: Record<string, Address> = { [WETH]: address("e7"), [WBTC]: address("b7") }
const FACTORY = address("d1")
const TABLE = address("fb")
/** The addresses the account derives next, in order, and one it was handed before. */
const NEW = getAddress(address("c1"))
const SECOND = getAddress(address("c3"))
const EARLIER = getAddress(address("c2"))

const spot = (id: string, underlying: Address) =>
  ({ id, decimals: 18, held: { underlying, portal: PORTALS[underlying] } } as unknown as SpotAsset)
const coin = (symbol: string, token: Address) => ({
  address: token,
  symbol,
  decimals: 18,
  settlesIn: token,
  swapped: false,
})

const L1 = parseAbi([
  "function rowFor(address token, address sipaFactory) view returns (address, address, uint128, uint128)",
  "function TX_AMOUNT_CAP() view returns (uint256)",
])

/** The forwarding table and the portals' caps, as the L1 node serves them. */
const serveL1 = async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body))
  const one = ({ id, params }: { id: number; params: [{ data: Hex }] }) => {
    const { functionName, args } = decodeFunctionData({ abi: L1, data: params[0].data })
    const result =
      functionName === "rowFor"
        ? encodeFunctionResult({
            abi: L1,
            functionName,
            result: [PORTALS[args[0].toLowerCase()]!, address("be"), 0n, 1n],
          })
        : encodeFunctionResult({ abi: L1, functionName, result: 10n ** 18n })
    return { jsonrpc: "2.0", id, result }
  }
  return Response.json(Array.isArray(body) ? body.map(one) : one(body))
}

const PROVING: SipaDepositEvent = { type: "broadcastProving", operationId: "op" }
const SENT: SipaDepositEvent = { type: "broadcastSent", tokens: [WETH, WBTC] }
const LANDED: SipaDepositEvent = { type: "broadcastLanded" }
const FAILED: SipaDepositEvent = {
  type: "broadcastFailed",
  failure: { code: "deposit.broadcastDropped" },
  at: NOW,
}
/** A row of the forwarding table that takes deposits. */
const ROW = { deposit: { sweepTip: 1n, beneficiaryFee: 0n } }
const BUILT = { node: { getL1Constants: async () => ({ l1GenesisTime: 0n, slotDuration: 72 }) } }

/**
 * The account's deposit sheet over fakes, whose `wallet` each request waits for before it hands out
 * an address, and whose `registrations` are the account's.
 */
function open({
  wallet = { ready: async () => BUILT },
  registrations = [],
}: { wallet?: { ready(): Promise<unknown> }; registrations?: unknown[] } = {}) {
  const read = <T>(value: T) => ({ read: async () => value })
  const none = { records: [], loaded: true, hydrated: true, failed: false }
  const tokens = { options: [coin("WETH", WETH), coin("WBTC", WBTC)] } as unknown as DepositTokens
  const store = createSipaDeposits({
    db: openDatabase(memoryBackend()),
    account: true,
    now: () => NOW,
  })
  /** The address saved with the broadcast it owes, as a hand-out saves it. */
  const hand = (sipaAddress: Address) =>
    store.applyAll([
      [
        sipaAddress,
        {
          type: "derived",
          fields: {
            sipaAddress,
            phase: "resolved",
            origin: { protocol: "factory", sipaFactory: FACTORY, forwardingTable: TABLE },
            recipientL2Address: ME,
            l1ChainId: foundry.id,
            networkId: "net",
            tokenAddress: WETH,
            tokenSymbol: "WETH",
            amountAtomic: "0",
            startTime: NOW,
          } as unknown as SipaDepositFields,
        },
      ],
      [
        sipaAddress,
        {
          type: "broadcastOwed",
          address: sipaAddress,
          owed: { kind: "deposit", shownAt: NOW, source: { type: "slot" } },
          at: NOW,
        },
      ],
    ])
  const tuple = {
    depositSIPAFactory: FACTORY,
    registrationSIPAFactory: address("d2"),
    addPasskeySIPAFactory: address("d3"),
    forwardingTable: TABLE,
  }
  const deployment = {
    forwardingTable: TABLE,
    bridges: [WETH, WBTC].map((token) => ({
      token,
      underlying: token,
      portal: PORTALS[token],
    })),
  }
  const derived = [NEW, SECOND]
  const lifecycle = createLifecycle(createPace(), () => {})
  const session = {
    identity: memoryStore({ value: { handle: "alice", address: ME } }),
    registrations: { view: memoryStore({ ...none, records: registrations }) },
    withdrawals: { list: memoryStore(none) },
    railPending: memoryStore({ status: "ready", value: { pending: "message" } }),
    wakeBroadcasts: () => {},
    // No Operation runs the broadcasts, so no hash is known for one that was sent.
    operations: { view: memoryStore(none) },
    sipaDeposits: store,
    sipaAddresses: {
      depositAddress: async () => {
        const next = derived.shift()!
        await hand(next)
        return { address: next, name: "alice", source: "derived" }
      },
    },
    sipaPipeline: { observedAt: memoryStore(undefined) },
    wallet,
    page: {
      now: () => NOW,
      visible: lifecycle.visible,
      seconds: createClock(1_000, () => Date.now()),
      config: { l1Chain: foundry, l1ChainId: foundry.id, l1RpcUrl: "http://l1.test/" },
      chain: {
        oxideTuple: read(tuple),
        oxideDeployment: read({ deployment, pinned: { underlying: WETH, tuple } }),
        sipaDeploymentTable: () =>
          read({ deployment, rows: deployment.bridges.map((b) => ({ bridge: b, intents: ROW })) }),
        tokenMetadata: () => read({ symbol: "", decimals: 18 }),
      },
      platform: {
        telemetry: { event: () => {} },
        errors: { report: () => {}, message: String },
        now: () => NOW,
      },
    },
  }
  const deposits = openInvestDeposits(
    session as unknown as Parameters<typeof openInvestDeposits>[0],
    "alice",
    ME,
    read(tokens) as unknown as Parameters<typeof openInvestDeposits>[3],
    read([spot("eth", WETH), spot("btc", WBTC)]) as unknown as Parameters<
      typeof openInvestDeposits
    >[4],
    {},
    lifecycle.backgroundWork,
  )
  /** The address announced to the relayer, for every token the table takes. */
  const announce = async (sipaAddress: Address) => {
    for (const event of [PROVING, SENT, LANDED]) await store.apply(sipaAddress, event)
  }
  /** The page's ask for ETH's address: what the request answered so far. */
  const ask = () => {
    const seen: { coin?: string; code?: string } = {}
    void deposits.deposit({ id: "eth" }).then(
      (offer) => (seen.coin = offer.coin),
      (error) => (seen.code = error.code),
    )
    return seen
  }
  return { deposits, store, hand, announce, ask, lifecycle }
}

/** Runs what is due, and the reads behind it. */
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
  vi.stubGlobal("fetch", serveL1)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("keeps the newest request's deposit when an older one finishes reading after it", async () => {
  let release = (_wallet: typeof BUILT) => {}
  const slow = new Promise<typeof BUILT>((resolve) => (release = resolve))
  const ready = vi.fn(async () => BUILT).mockReturnValueOnce(slow)
  const { deposits, hand, announce } = open({ wallet: { ready } })
  await hand(EARLIER)
  await announce(EARLIER)

  const older = deposits.deposit({ id: "eth" })
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
  const newest = deposits.deposit({ id: "btc" })
  await settle()
  await newest
  release(BUILT)

  await expect(older).rejects.toMatchObject({ code: "aborted" })
  expect(deposits.view.get()?.id).toBe("btc")
  deposits.close()
})

describe("an investing asset's deposit address", () => {
  it("shows once its broadcast landed, and stays when the broadcast is owed again", async () => {
    const { deposits, store, ask } = open()
    const seen = ask()
    await settle()
    expect((await store.get(NEW))?.broadcast?.state).toBe("queued")
    for (const event of [PROVING, SENT]) {
      await store.apply(NEW, event)
      await settle()
      expect(seen).toEqual({})
      expect(deposits.view.get()).toBeUndefined()
    }
    await store.apply(NEW, LANDED)
    await settle()
    expect(seen).toEqual({ coin: "WETH" })
    expect(deposits.view.get()?.address).toBe(NEW)

    await store.apply(NEW, { type: "broadcastRepublish", sinceBlock: 1, at: NOW })
    expect((await store.get(NEW))?.broadcast?.state).toBe("queued")
    expect(deposits.view.get()?.address).toBe(NEW)
    deposits.close()
  })

  it("holds background time until its broadcast landed, as Add money's does", async () => {
    const { deposits, store, ask, lifecycle } = open()
    ask()
    await settle()
    expect(lifecycle.busy.get()).toEqual({ work: ["depositAddress"] })
    await store.apply(NEW, PROVING)
    await settle()
    expect(lifecycle.busy.get()).toEqual({ work: ["depositAddress"] })
    await store.apply(NEW, SENT)
    await settle()
    expect(lifecycle.busy.get()).toEqual({ work: ["depositAddress"] })
    await store.apply(NEW, LANDED)
    await settle()
    expect(lifecycle.busy.get()).toBeUndefined()
    deposits.close()
  })

  it("announced before shows again at once, rather than a new one", async () => {
    const { deposits, hand, announce, ask } = open()
    await hand(EARLIER)
    await announce(EARLIER)
    ask()
    await settle()
    expect(deposits.view.get()?.address).toBe(EARLIER)
    deposits.close()
  })

  it.each([
    { state: "landed", rest: [LANDED] },
    { state: "sent", rest: [] },
  ])("gives way to a new one when its $state broadcast leaves the asset out", async ({ rest }) => {
    const { deposits, store, hand, announce, ask } = open()
    await hand(EARLIER)
    const sent: SipaDepositEvent = { type: "broadcastSent", tokens: [WBTC] }
    for (const event of [PROVING, sent, ...rest]) await store.apply(EARLIER, event)
    ask()
    await settle()
    expect(deposits.view.get()).toBeUndefined()
    await announce(NEW)
    await settle()
    expect(deposits.view.get()?.address).toBe(NEW)
    deposits.close()
  })

  it("asked for again during the wait shows for the newest ask alone", async () => {
    const { deposits, announce, ask } = open()
    const older = ask()
    await settle()
    const newest = deposits.deposit({ id: "btc" })
    await settle()
    await announce(NEW)
    await settle()
    expect((await newest).coin).toBe("WBTC")
    expect(older).toEqual({ code: "aborted" })
    expect(deposits.view.get()).toMatchObject({ id: "btc", address: NEW })
    deposits.close()
  })

  it("closed during the wait never shows", async () => {
    const { deposits, announce, ask } = open()
    const seen = ask()
    await settle()
    deposits.close()
    await announce(NEW)
    await settle()
    expect(seen).toEqual({ code: "aborted" })
    expect(deposits.view.get()).toBeUndefined()
  })

  it("follows what it takes in, though the account's @tag still shows as pending", async () => {
    const unread = {
      tag: "alice",
      l2Address: ME,
      phase: "confirmed",
      notice: { recovery: true },
      startTime: NOW,
    }
    const { deposits, store, announce, ask } = open({ registrations: [unread] })
    ask()
    await settle()
    await announce(NEW)
    await settle()
    await store.apply(NEW, {
      type: "observed",
      fields: { heldBalances: { [WETH]: String(10n ** 17n) } },
    })
    expect(deposits.view.get()).toMatchObject({ address: NEW, funded: true })
    expect(deposits.view.get()?.arriving).toMatch(/^0\.09/)
    deposits.close()
  })

  it.each<{ ends: string; end: (store: SipaDeposits) => Promise<unknown>; code: string }>([
    {
      ends: "fails",
      end: async (store) => {
        await store.apply(NEW, PROVING)
        await failTwice(store, NEW)
      },
      code: "deposit.broadcastDropped",
    },
    {
      ends: "is put off",
      end: (store) => store.apply(NEW, { type: "broadcastDeferred", until: NOW + 30_000 }),
      code: "deposit.broadcastFailed",
    },
    {
      ends: "waits for the account's @tag",
      end: (store) =>
        store.apply(NEW, { type: "broadcastDeferred", until: NOW + 30_000, wait: "registration" }),
      code: "registration.pending",
    },
    {
      ends: "gets no answer",
      end: async (store) => {
        for (const event of [PROVING, SENT]) await store.apply(NEW, event)
      },
      code: "deposit.broadcastFailed",
    },
  ])(
    "is refused when its broadcast $ends, and asking again shows the same one once it lands",
    async ({ end, code }) => {
      const { deposits, store, ask } = open()
      const first = ask()
      await settle()
      await end(store)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(first).toEqual({ code })
      expect(deposits.view.get()).toBeUndefined()

      const second = ask()
      await settle()
      expect(second).toEqual({})
      // Due at once, not after the wait a failed attempt leaves.
      expect((await store.get(NEW))?.broadcast?.retryAt).toBeUndefined()
      await store.apply(NEW, LANDED)
      await settle()
      expect(second).toEqual({ coin: "WETH" })
      expect(deposits.view.get()?.address).toBe(NEW)
      deposits.close()
    },
  )
})
