// @vitest-environment node
/**
 * The pipeline's tasks under the runtime. Without a page no config boots, so every pass fails at its
 * first read, and the backoff each task saves counts the runs it made. With `pageOver`, passes run
 * whole over the fake chain.
 */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { deploymentOfTuples } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { mainnet } from "viem/chains"
import {
  createCatchUp,
  createMilestones,
  createResolverWindow,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  RESOLVER_SLOTS,
  startRuntime,
  windowKeys,
} from "@obsidion/front-core"
import { sipaPipeline } from "@obsidion/wallet-features/flows/deposit/sipaTasks"
import {
  HOLDINGS_READER,
  readsBalances,
  type L1Call,
} from "../../../../../front-core/test/oxide/pipeline/fakeL1"
import { rpcOf } from "../../../../../front-core/test/oxide/pipeline/fakeRpc"
import {
  CAP,
  DAI,
  MSK,
  pipelineWorld,
  RECIPIENT,
  RECOVERY_ACCOUNT,
  RESOLVER_DEPLOYMENT,
  salt,
  TUPLE,
  type PipelineWorld,
} from "../../../../../front-core/test/oxide/pipeline/world"

const BACKOFF_MS = 12_000
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const stops: (() => void)[] = []
// The hashing library loads once: a load that begins on a test's fake clock never ends.
beforeAll(async () => void (await (await pipelineWorld()).derive(salt(1))))
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

let pages = 0

/**
 * The page, wallet and keys of the account whose chain is `w`. Each page has an RPC URL of its own,
 * so what an earlier one left running reads nothing from this one's.
 */
function pageOver(w: PipelineWorld) {
  const answer = (value: unknown) => ({ read: async () => value })
  const deployedAtBlock = (w.l1.head - 1_000n).toString()
  const tuple = { ...TUPLE, underlying: DAI, deployedAtBlock } as OxideEnvTuple
  const deployment = deploymentOfTuples([tuple])
  const [bridge] = deployment.bridges
  const terms = { sweepTip: 1n, beneficiaryFee: 0n }
  const l1RpcUrl = `https://rpc.test/${pages++}`
  const rpc = rpcOf(w.l1, () => false)
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url !== l1RpcUrl) throw new TypeError("Failed to fetch")
    return rpc(url, init)
  })
  return {
    page: {
      now: () => Date.now(),
      config: { l1ChainId: 1, l1Chain: mainnet, l1RpcUrl },
      chain: {
        oxideTuple: answer(tuple),
        deploymentTable: answer({
          deployment,
          rows: [{ bridge, intents: { deposit: terms }, txAmountCap: CAP }],
        }),
        tokenMetadata: () => answer({ symbol: "DAI", decimals: 18 }),
        txAmountCap: () => answer(CAP),
      },
    },
    wallet: { ...w.l2.wallet, node: w.l2.node, networkId: "0xnet" },
    keys: {
      recipient: RECIPIENT,
      msk: MSK,
      stealthKey: w.stealth,
      recoveryAccount: RECOVERY_ACCOUNT,
    },
    backend: w.backend,
    db: w.db,
    store: w.store,
    /** The resolvers whose addresses the full scan reads. */
    resolvers: [] as (typeof RESOLVER_DEPLOYMENT)[],
  }
}

function start(over: Partial<ReturnType<typeof pageOver>> = {}) {
  const backend = over.backend ?? memoryBackend()
  const db = over.db ?? openDatabase(backend)
  const store = over.store ?? createSipaDeposits({ db, account: true, now: () => Date.now() })
  const catchUp = createCatchUp()
  const milestones = createMilestones({ catchUp, sinceLoad: () => performance.now() })
  const visible = memoryStore(true).readonly
  const custody = memoryStore(false)
  const pipeline = sipaPipeline({
    store,
    registrations: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    db,
    wallet: fixed("wallet", (over.wallet ?? { networkId: "0xnet" }) as never),
    keys: fixed("keys", (over.keys ?? {}) as never),
    discovery: () => fixed("discovery", {} as never),
    deployments: () => ({ read: async () => over.resolvers ?? [] } as never),
    account: fixed("account", {} as never),
    token: fixed("token", {} as never),
    milestones,
    visible,
    catchUp,
    custody: custody.readonly,
    refreshBalance: async () => {},
    wakeBroadcasts: () => {},
    upgrades: { directBatches: async () => [] },
    page: (over.page ?? { now: () => Date.now() }) as never,
  })
  const runtime = startRuntime([pipeline.check, pipeline.scan], {
    db,
    milestones,
    visible,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  stops.push(
    () => runtime.stop(),
    () => milestones.stop(),
  )
  /** The task's failed runs in a row, as its saved backoff holds them. */
  const failures = (name: string) =>
    Number(backend.entries.get(`runtime/backoff/${name}`)?.split(" ")[0] ?? 0)
  return { pipeline, milestones, custody, failures }
}

describe("sipaPipeline tasks", () => {
  it("backs off a failing full pass after the first balance, and no run between clears it", async () => {
    const h = start()
    await advance(60_000)
    expect(h.failures("sipaScan")).toBe(0)
    h.milestones.mark("firstBalance")
    await advance(0)
    expect(h.failures("sipaScan")).toBe(1)
    await advance(BACKOFF_MS - 1)
    expect(h.failures("sipaScan")).toBe(1)
    await advance(1)
    expect(h.failures("sipaScan")).toBe(2)
    await advance(2 * BACKOFF_MS - 1)
    expect(h.failures("sipaScan")).toBe(2)
    await advance(1)
    expect(h.failures("sipaScan")).toBe(3)
  })

  it("reads L1 only while a screen subscribes to an address or signup holds funds", async () => {
    const h = start()
    await advance(60_000)
    expect(h.failures("sipaCheck")).toBe(0)
    const release = h.pipeline.observedAt.subscribe(() => {})
    await advance(0)
    expect(h.failures("sipaCheck")).toBe(1)
    release()
    await advance(10 * BACKOFF_MS)
    expect(h.failures("sipaCheck")).toBe(1)
    h.custody.set(true)
    await advance(0)
    expect(h.failures("sipaCheck")).toBe(2)
    h.custody.set(false)
    await advance(10 * BACKOFF_MS)
    expect(h.failures("sipaCheck")).toBe(2)
  })

  it("reads within 30 s for a subscriber that arrives during a long run of failed reads", async () => {
    const h = start()
    const release = h.pipeline.observedAt.subscribe(() => {})
    await advance(0)
    // Backoffs of 12, 24 and then 30 s: uncapped, the next would be 96 s.
    for (const ms of [12_000, 24_000, 30_000]) await advance(ms)
    expect(h.failures("sipaCheck")).toBe(4)
    release()
    await advance(1_000)
    h.pipeline.observedAt.subscribe(() => {})
    await advance(29_000 - 1)
    expect(h.failures("sipaCheck")).toBe(4)
    await advance(1)
    expect(h.failures("sipaCheck")).toBe(5)
  })

  it("checks at its interval while there is no address to follow", async () => {
    const h = start(pageOver(await pipelineWorld()))
    h.pipeline.observedAt.subscribe(() => {})
    while (h.pipeline.passedAt.get() === undefined) await advance(1)
    const first = h.pipeline.passedAt.get()!
    await advance(5_000)
    expect(h.failures("sipaCheck")).toBe(0)
    expect(h.pipeline.passedAt.get()).toBeGreaterThan(first)
  })

  it.each<[string, (h: ReturnType<typeof start>) => unknown]>([
    ["sipaCheck", (h) => h.pipeline.observedAt.subscribe(() => {})],
    ["sipaScan", (h) => h.milestones.mark("firstBalance")],
  ])(
    "%s backs off while an RPC answers no balance, and finds the payment once it does",
    async (name, begin) => {
      const w = await pipelineWorld()
      const tracked = await w.derive(salt(1))
      await w.saved(tracked, { phase: "broadcast", observedFrom: (w.l1.head - 100n).toString() })
      w.pay(tracked.address, 10n ** 18n)
      w.l1.failing = readsBalances
      const h = start(pageOver(w))
      // A pass hashes addresses, which takes real time and none on the test's clock.
      const until = async (count: number) => {
        while (h.failures(name) !== count) await advance(1)
      }
      const balanceReads = () => w.l1.calls.filter(readsBalances).length

      begin(h)
      await until(1)
      expect(await w.get(tracked.address)).toMatchObject({ phase: "broadcast" })
      // The run failed only once the screens had what the pass did read.
      expect(h.pipeline.passedAt.get()).toBeDefined()
      const first = balanceReads()
      await advance(BACKOFF_MS - 1_000)
      expect(balanceReads()).toBe(first)
      await advance(1_000)
      await until(2)
      const second = balanceReads()
      await advance(2 * BACKOFF_MS - 1_000)
      expect(balanceReads()).toBe(second)

      w.l1.failing = () => false
      await advance(1_000)
      await until(0)
      expect(await w.get(tracked.address)).toMatchObject({ phase: "sweeping" })
    },
    60_000,
  )

  describe("over an RPC that answers part of the balances", { timeout: 180_000 }, () => {
    const chainNow = (w: PipelineWorld) => Number(w.l1.timeOf(w.l1.head)) * 1000
    /** One in the 249 addresses of each Multicall3 call that reads some of the window. */
    let paid: Address[]
    beforeAll(async () => {
      const w = await pipelineWorld()
      const window = await createResolverWindow(RESOLVER_SLOTS)(
        windowKeys({ stealthKey: w.stealth, msk: MSK, recipient: RECIPIENT } as never),
        [RESOLVER_DEPLOYMENT],
        [],
        chainNow(w),
      )
      paid = [0, 249, 498, 747, 996, 1_245].map((at) => window[at]!.sipaAddress)
    }, 180_000)

    async function paidWorld() {
      const w = await pipelineWorld()
      vi.setSystemTime(chainNow(w))
      for (const address of paid) w.l1.setBalance(address, DAI, 10n ** 18n)
      return {
        found: async () => (await Promise.all(paid.map((a) => w.get(a)))).filter(Boolean).length,
        /**
         * From now on the RPC refuses the compact read, and answers one Multicall3 call, then one
         * more after each `reset`.
         */
        answersOne(reset: (call: L1Call) => boolean = () => false) {
          let taken = 0
          w.l1.failing = (call) => {
            if (reset(call)) taken = 0
            return call.fn === HOLDINGS_READER || (call.fn === "aggregate3" && ++taken > 1)
          }
        },
        /** Opens the wallet, and returns once its first full pass ended. */
        async open() {
          const h = start({ ...pageOver(w), resolvers: [RESOLVER_DEPLOYMENT] })
          h.milestones.mark("firstBalance")
          while (h.pipeline.passedAt.get() === undefined) await advance(1)
          return h
        },
      }
    }

    it.each([
      ["no screen shows an address", false],
      ["a screen shows one, and runs its own checks between the scans", true],
    ])("finds every payment within minutes, with no backoff, while %s", async (_, watched) => {
      const { answersOne, open, found } = await paidWorld()
      // A pass reads the head once.
      answersOne((call) => call.method === "eth_blockNumber")

      const h = await open()
      if (watched) h.pipeline.observedAt.subscribe(() => {})
      const opened = Date.now()
      let failures = 0
      while ((await found()) < paid.length && Date.now() - opened < 5 * 60_000) {
        await advance(100)
        failures = Math.max(failures, h.failures("sipaScan"))
      }

      expect(await found()).toBe(paid.length)
      expect(failures).toBe(0)
    })

    it("reads other addresses on the next visit, however short each is", async () => {
      const { answersOne, open, found } = await paidWorld()
      const began = Date.now()

      // An hour apart, the passes start where they find two different payments.
      for (const visit of [1, 2]) {
        vi.setSystemTime(began + visit * 3_600_000)
        answersOne()
        await open()
        for (const stop of stops.splice(0)) stop()
        expect(await found()).toBe(visit)
      }
    })
  })
})
