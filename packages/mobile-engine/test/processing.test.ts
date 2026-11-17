// Why a funded deposit still waits: front-core's reason in the activity, and Check again.
import { createPace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import type { PinnedOxideDeployment } from "@obsidion/core/oxide"
import { toFailure } from "@obsidion/core/errors"
import {
  createBalanceStore,
  createCatchUp,
  createPortalCapacityRegistry,
  memoryBackend,
  memoryStore,
  openDatabase,
  openSessionCore,
  processingCopy,
  queries,
  SIPA_PROCESSING_COPY,
  type DepositToken,
  type DepositTokens,
  type PortalCapacityKey,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingState,
} from "@obsidion/front-core"
import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { openActivity } from "../src/app/activity"
import { openDeposit, type DepositReads } from "../src/app/deposit"
import { processingObservers } from "../src/app/processing"
import type { DepositWaiting } from "../src/protocol"

const NOW = 1_800_000_000_000
const DAI = 10n ** 18n
const DAI_TOKEN = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const USDC_TOKEN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const PORTAL = `0x${"11".repeat(20)}`
const TABLE = `0x${"fb".repeat(20)}`
const SIPA = `0x${"aa".repeat(20)}`
/** Past front-core's stuck clock, which a reason that is no blocker waits for. */
const OVERDUE = 10 * 60_000

const dai: DepositToken = {
  address: DAI_TOKEN,
  symbol: "DAI",
  decimals: 18,
  settlesIn: DAI_TOKEN,
  swapped: false,
}
const usdc: DepositToken = {
  address: USDC_TOKEN,
  symbol: "USDC",
  decimals: 6,
  settlesIn: DAI_TOKEN,
  swapped: true,
}
const TOKENS: DepositTokens = { options: [dai, usdc], offered: [dai, usdc], settlement: dai }

/** Funds at an account's deposit address, which no sweep has moved. */
const funded = (over: Partial<SipaDeposit> = {}) =>
  ({
    sipaAddress: SIPA,
    recipientL2Address: `0x${"1f".repeat(32)}`,
    messageSecret: "0x01",
    recoveryAddress: `0x${"0c".repeat(20)}`,
    origin: {
      protocol: "account",
      forwardingTable: TABLE,
      sipaFactory: `0x${"fa".repeat(20)}`,
      implementation: `0x${"1e".repeat(20)}`,
      intentHash: "0x02",
      rollupVersion: "1",
      resweepable: false,
      recoveryAccount: `0x${"0c".repeat(20)}`,
      recoveryCommitment: "0x03",
      accountFactory: `0x${"af".repeat(20)}`,
    },
    l1ChainId: 1,
    amount: "100",
    tokenSymbol: "DAI",
    tokenAddress: DAI_TOKEN,
    tokenDecimals: 18,
    phase: "broadcast",
    startTime: NOW - OVERDUE,
    ...over,
  } as SipaDeposit)
/** Swapped into DAI before the deposit. */
const swapped = (over: Partial<SipaDeposit> = {}) =>
  funded({
    tokenAddress: USDC_TOKEN,
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    rowToken: DAI_TOKEN,
    ...over,
  })
const saved = (...records: SipaDeposit[]) =>
  memoryStore<RecordSet<SipaDeposit>>({ records, loaded: true, failed: false })

/** front-core's words for `state`, capacity counted in `symbol`. */
const words = (state: SipaProcessingState, symbol: string): DepositWaiting => ({
  sipaAddress: SIPA,
  short: SIPA_PROCESSING_COPY[state.reason.kind].short,
  ...processingCopy(state, symbol),
})

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

/** The page's clock, which a test moves on. */
let clock = NOW
const now = () => clock
afterEach(() => void (clock = NOW))

/**
 * The account's activity over `records` and `processing`, followed as the app's bridge follows it:
 * what the deposit's row says of why it waits.
 */
function waitingIn(
  records: ReadonlyStore<RecordSet<SipaDeposit>>,
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>,
  coins: ReadonlyStore<QueryState<DepositTokens>> = memoryStore<QueryState<DepositTokens>>({
    status: "pending",
  }),
) {
  const db = openDatabase(memoryBackend())
  const catchUp = createCatchUp()
  const core = openSessionCore({ db, now, sinceLoad: () => 0, catchUp, account: true })
  const activity = openActivity({
    db,
    now,
    transfers: core.transfers,
    links: core.paylinks,
    catchUp,
    visible: memoryStore(true),
    balance: { store: createBalanceStore({ db, now }), scope: "test" },
    milestones: core.milestones,
    // None of these is read until a scan or a link pass runs.
    wallet: { networkId: "sandbox" } as never,
    account: { getAddress: () => `0x${"00".repeat(31)}1f` } as never,
    token: {} as never,
    contracts: {} as never,
    masterSecret: {} as never,
    info: { address: `0x${"00".repeat(31)}3c`, symbol: "DAI", decimals: 18 },
    deposits: { view: records },
    processing,
    coins,
    operations: core.operations,
    network: "sandbox" as Network,
    nodeUrl: "http://node.test",
    resolveTag: () => Promise.reject(new Error("no names are resolved here")),
    contacts: core.contacts,
    linkFor: () => "https://wallet.test/link",
  })
  stops.push(activity.list.subscribe(() => {}))
  return () => {
    const item = activity.list.get().items.find((i) => i.kind === "deposit")
    return item?.kind === "deposit" ? item.waiting : undefined
  }
}

describe("why a deposit waits, in its activity row", () => {
  const at = NOW - 1_000
  const capacity: SipaProcessingState = {
    reason: {
      kind: "capacity",
      requiredAtomic: 99n * DAI,
      availableAtomic: 0n,
      refill: { status: "estimate", seconds: 2_592n },
      decimals: 18,
      observedAt: at,
    },
    blocker: { kind: "capacity", observedAt: at },
  }
  const processing: SipaProcessingState = {
    reason: { kind: "processing", availableAtomic: 1_000n * DAI, decimals: 18, observedAt: at },
  }

  it.each<{ name: string; state: SipaProcessingState; age: number; said: boolean }>([
    { name: "short of capacity, at once", state: capacity, age: 60_000, said: true },
    {
      name: "larger than the network's capacity, at once",
      state: {
        reason: {
          kind: "ceiling",
          requiredAtomic: 60_000n * DAI,
          ceilingAtomic: 50_000n * DAI,
          decimals: 18,
          observedAt: at,
        },
        blocker: { kind: "ceiling", observedAt: at },
      },
      age: 60_000,
      said: true,
    },
    {
      name: "larger than one deposit, at once",
      state: {
        reason: { kind: "operation-cap", observedAt: at },
        blocker: { kind: "operation-cap", observedAt: at },
      },
      age: 60_000,
      said: true,
    },
    {
      name: "a remembered blocker the last read could not confirm, at once",
      state: {
        reason: { kind: "unavailable", cause: "capacity-unread" },
        blocker: { kind: "capacity", observedAt: at },
      },
      age: 60_000,
      said: true,
    },
    { name: "waiting for processing, once overdue", state: processing, age: OVERDUE, said: true },
    { name: "waiting for processing, not before", state: processing, age: 60_000, said: false },
    {
      name: "checking, once overdue",
      state: { reason: { kind: "checking" } },
      age: OVERDUE,
      said: true,
    },
    {
      name: "a reason that tells nothing, never",
      state: { reason: { kind: "unavailable", cause: "portal-unknown" } },
      age: OVERDUE,
      said: false,
    },
  ])("says front-core's reason for a deposit $name", ({ state, age, said }) => {
    const waiting = waitingIn(
      saved(funded({ startTime: NOW - age })),
      memoryStore(new Map([[SIPA.toLowerCase(), state]])),
    )
    expect(waiting()).toEqual(said ? words(state, "DAI") : undefined)
  })

  it("counts a swapped coin's capacity in the token its row settles in, once the coins are read", () => {
    const coins = memoryStore<QueryState<DepositTokens>>({ status: "pending" })
    const waiting = waitingIn(
      saved(swapped()),
      memoryStore(new Map([[SIPA.toLowerCase(), capacity]])),
      coins,
    )
    expect(waiting()).toEqual(words(capacity, "USDC"))
    coins.set({ status: "ready", value: TOKENS, refreshing: false })
    expect(waiting()).toEqual(words(capacity, "DAI"))
  })
})

/** An L1 whose forwarding table routes the DAI row alone, to `PORTAL`. */
const l1 = {
  readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
    if (functionName === "TX_AMOUNT_CAP") return 10_000n * DAI
    const token = String(args?.[0]).toLowerCase()
    if (functionName === "rowFor" && token === DAI_TOKEN.toLowerCase())
      return [PORTAL, `0x${"be".repeat(20)}`, 0n, DAI / 2n]
    throw new Error(`the table routes no ${token}`)
  },
}

const snapshot = (key: PortalCapacityKey, availableAtomic: bigint): PortalCapacitySnapshot => ({
  chainId: key.chainId,
  portal: key.portal,
  token: key.token,
  decimals: 18,
  blockNumber: 10n,
  blockTimestamp: BigInt(Math.floor(clock / 1000)),
  rateAtomicPerSecond: (50_000n * DAI) / 86_400n,
  globalLimitAtomic: 50_000n * DAI,
  availableAtomic,
  txAmountCapAtomic: 10_000n * DAI,
})

/** The page's processing observers over `l1`, whose bucket holds `bucket.available`. */
function page(bucket: { available: bigint }) {
  const query = queries({ pace: createPace(), visible: memoryStore(true), now })
  const pinned = {
    deployment: { feeToken: DAI_TOKEN },
    pinned: { underlying: DAI_TOKEN },
  } as unknown as PinnedOxideDeployment
  return processingObservers({
    query,
    client: () => l1 as never,
    chain: {
      oxideDeployment: query<[], PinnedOxideDeployment>("oxideDeployment", {
        load: () => Promise.resolve(pinned),
      })(),
    },
    swapChainId: 1n,
    capacity: createPortalCapacityRegistry({
      read: (key) => Promise.resolve(snapshot(key, bucket.available)),
      // No reference bounds the head here, as on the sandbox.
      policy: { maxHeadAgeMs: Infinity },
      now,
      query,
    }),
    l1ChainId: 1,
    now,
  })
}

describe("the processing observer, in the activity", () => {
  it.each([
    { coin: "DAI", record: funded },
    { coin: "USDC, which swaps into DAI,", record: swapped },
  ])(
    "says a deposit of $coin waits for capacity on its row's portal, and nothing once its sweep is seen",
    async ({ record }) => {
      const records = saved(record({ startTime: NOW - 60_000 }))
      const observer = page({ available: 0n })(records.readonly)
      const waiting = waitingIn(records.readonly, observer.states)
      await vi.waitFor(() => expect(waiting()?.short).toBe(SIPA_PROCESSING_COPY.capacity.short))
      records.set({
        records: [record({ phase: "sweeping", sweepTxHash: `0x${"5e".repeat(32)}` })],
        loaded: true,
        failed: false,
      })
      expect(waiting()).toBeUndefined()
    },
  )

  it("reads a waiting deposit's capacity again when the app asks to check again", async () => {
    const bucket = { available: 0n }
    const records = saved(funded())
    const observer = page(bucket)(records.readonly)
    const waiting = waitingIn(records.readonly, observer.states)
    await vi.waitFor(() => expect(waiting()?.short).toBe(SIPA_PROCESSING_COPY.capacity.short))
    const query = queries({ pace: createPace(), visible: memoryStore(true), now })
    const reads: DepositReads = {
      coins: query<[], DepositTokens>("depositTokens", { load: () => Promise.resolve(TOKENS) })(),
      limits: () => Promise.reject(new Error("no limits are read here")),
      spotted: () => Promise.reject(new Error("no funds are read here")),
      processing: () => observer,
    }
    const slice = openDeposit({
      reads: () => reads,
      address: () => {
        throw new Error("no address is held here")
      },
      held: memoryStore(undefined),
      records,
      watching: () => {
        throw new Error("no address is watched here")
      },
      processing: () => observer,
      failureOf: toFailure,
    })
    bucket.available = 1_000n * DAI
    clock += 1_000
    await expect(slice.act({ action: "recheck", sipaAddress: SIPA })).resolves.toBeNull()
    expect(waiting()?.short).toBe(SIPA_PROCESSING_COPY.processing.short)
  })
})
