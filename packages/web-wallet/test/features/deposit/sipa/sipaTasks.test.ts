// @vitest-environment node
/**
 * The pipeline's tasks under the runtime. With no rail, every pass fails at its first read, and the
 * backoff each task saves counts the runs it made. The claim task's tests give it a rail.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createPace } from "@obsidion/core/cadence"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createCatchUp,
  createMilestones,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type SipaDepositFields,
} from "@obsidion/front-core"
import { sipaPipeline } from "@obsidion/wallet-features/flows/deposit/sipaTasks"

const BACKOFF_MS = 12_000
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const stops: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The pipeline under the runtime; with `claim`, the claim task alone, on that rail. */
function start(claim?: ClaimWorld) {
  const backend = memoryBackend()
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now: () => Date.now() })
  const catchUp = createCatchUp()
  const milestones = createMilestones({ catchUp, sinceLoad: () => performance.now() })
  const visible = memoryStore(true).readonly
  const custody = memoryStore(false)
  const pipeline = sipaPipeline({
    store,
    registrations: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    db,
    wallet: fixed("wallet", { networkId: "0xnet", node: claim?.node } as never),
    keys: fixed("keys", { recipient: RECIPIENT } as never),
    discovery: () => fixed("discovery", {} as never),
    deployments: () => ({ read: async () => [] } as never),
    account: fixed("account", {} as never),
    token: fixed("token", { claimSweptDeposit: claim?.claimSweptDeposit } as never),
    milestones,
    visible,
    catchUp,
    custody: custody.readonly,
    refreshBalance: async () => {},
    wakeBroadcasts: () => {},
    upgrades: { directBatches: async () => [] },
    page: {
      now: () => Date.now(),
      config: { l1ChainId: 1 },
      chain: claim?.chain,
      platform: { telemetry: { event: () => {} } },
    } as never,
  })
  const runtime = startRuntime(claim ? [pipeline.claim] : [pipeline.check, pipeline.scan], {
    db,
    milestones,
    visible,
    // In a test world every poll waits for a chain change: a cadence never ends on its own.
    pace: createPace({ signalled: !!claim }),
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
  return { pipeline, milestones, custody, failures, store }
}

const TOKEN = `0x${"7e".repeat(20)}`
const TUPLE: OxideEnvTuple = {
  version: "v6",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: `0x${"a0".repeat(20)}`,
  token: TOKEN,
  underlying: TOKEN,
  l2Token: `0x${"a0".repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  forwardingTable: `0x${"fb".repeat(20)}`,
  feeToken: TOKEN,
  depositSubsidy: `0x${"5b".repeat(20)}`,
}
const DEPLOYMENT = deploymentOfTuples([TUPLE])
const TABLE: OxideDeploymentTable = {
  deployment: DEPLOYMENT,
  rows: [
    {
      bridge: DEPLOYMENT.bridges[0]!,
      intents: { deposit: { sweepTip: 0n, beneficiaryFee: 0n } },
      txAmountCap: 10n ** 24n,
    },
  ],
}
const RECIPIENT = AztecAddress.fromStringUnsafe(`0x0a${"a1".repeat(31)}`)
const SIPA = `0x${"5a".repeat(20)}`

/** What the claim task reads: the chain's rail, the node that says the message is in, the claim. */
interface ClaimWorld {
  chain: unknown
  node: unknown
  claimSweptDeposit: () => Promise<void>
}

/** A rail whose tuple reads `tuple()`, and whose deposit message is in the chain's tree. */
function claimWorld(opts: {
  tuple?: () => Promise<OxideEnvTuple>
  claimSweptDeposit: () => Promise<void>
}): ClaimWorld {
  return {
    chain: {
      oxideTuple: { read: opts.tuple ?? (async () => TUPLE) },
      deploymentTable: { read: async () => TABLE },
      tokenMetadata: () => ({ read: async () => ({ symbol: "TEST", decimals: 18 }) }),
    },
    node: {
      getL1ToL2MessageIndex: async () => 0n,
      getBlockData: async () => ({
        header: { state: { l1ToL2MessageTree: { nextAvailableLeafIndex: 1 } } },
      }),
    },
    claimSweptDeposit: opts.claimSweptDeposit,
  }
}

/** One deposit swept at inbox 5, its claim not run yet. */
async function sweptDeposit(store: ReturnType<typeof start>["store"]) {
  await store.adopt({
    sipaAddress: SIPA,
    version: 2,
    recipientL2Address: RECIPIENT.toString(),
    messageSecret: "0x07",
    recipientHash: "0x03",
    recoveryAddress: "",
    l1ChainId: 1,
    networkId: "0xnet",
    amount: "1",
    tokenSymbol: "TEST",
    tokenAddress: TOKEN,
    phase: "pendingClaim",
    startTime: 0,
    pendingSweeps: [
      {
        inboxIndex: "5",
        amount: "1000",
        messageKey: "0x01",
        blockNumber: "1",
        sweepTxHash: `0x${"cc".repeat(32)}`,
        portal: TUPLE.portal,
      },
    ],
  } as SipaDepositFields)
  return async () => (await store.get(SIPA))?.phase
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
})

describe("sipaPipeline claim task", () => {
  it("claims a sweep whose claim failed once on its backoff, with no chain change between", async () => {
    let claims = 0
    const h = start(
      claimWorld({
        claimSweptDeposit: async () => {
          if (++claims === 1) throw new Error("deposit message does not exist")
        },
      }),
    )
    const phase = await sweptDeposit(h.store)
    h.milestones.mark("firstBalance")
    await advance(0)
    expect(h.failures("sipaClaim")).toBe(1)
    expect(await phase()).toBe("pendingClaim")
    await advance(BACKOFF_MS)
    expect(await phase()).toBe("claimed")
    expect(h.failures("sipaClaim")).toBe(0)
  })

  it("fails a claim pass that never settles, so the next pass claims", async () => {
    let reads = 0
    const h = start(
      claimWorld({
        tuple: () => (++reads === 1 ? new Promise<never>(() => {}) : Promise.resolve(TUPLE)),
        claimSweptDeposit: async () => {},
      }),
    )
    const phase = await sweptDeposit(h.store)
    h.milestones.mark("firstBalance")
    await advance(300_000 - 1)
    expect(h.failures("sipaClaim")).toBe(0)
    await advance(1)
    expect(h.failures("sipaClaim")).toBe(1)
    await advance(BACKOFF_MS)
    expect(await phase()).toBe("claimed")
  })
})
