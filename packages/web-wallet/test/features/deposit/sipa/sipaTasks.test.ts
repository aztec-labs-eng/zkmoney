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
import { mainnet } from "viem/chains"
import {
  createCatchUp,
  createMilestones,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
} from "@obsidion/front-core"
import { sipaPipeline } from "@obsidion/wallet-features/flows/deposit/sipaTasks"
import { readsBalances } from "../../../../../front-core/test/oxide/pipeline/fakeL1"
import { rpcOf } from "../../../../../front-core/test/oxide/pipeline/fakeRpc"
import {
  CAP,
  DAI,
  MSK,
  pipelineWorld,
  RECIPIENT,
  RECOVERY_ACCOUNT,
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

/** The page, wallet and keys of the account whose chain is `w`. */
function pageOver(w: PipelineWorld) {
  const answer = (value: unknown) => ({ read: async () => value })
  const deployedAtBlock = (w.l1.head - 1_000n).toString()
  const tuple = { ...TUPLE, underlying: DAI, deployedAtBlock } as OxideEnvTuple
  const deployment = deploymentOfTuples([tuple])
  const [bridge] = deployment.bridges
  const terms = { sweepTip: 1n, beneficiaryFee: 0n }
  vi.stubGlobal(
    "fetch",
    rpcOf(w.l1, () => false),
  )
  return {
    page: {
      now: () => Date.now(),
      config: { l1ChainId: 1, l1Chain: mainnet, l1RpcUrl: "https://rpc.test" },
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
    deployments: () => ({ read: async () => [] } as never),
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
      const until = async (count: number) => {
        for (let i = 0; i < 5_000 && h.failures(name) !== count; i++) await advance(1)
        expect(h.failures(name)).toBe(count)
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
  )
})
