import { createPace } from "@obsidion/core/cadence"
import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  evaluateCapacityEligibility,
  liveStore,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type CapacityEligibility,
  type ReadonlyStore,
  type DepositDisplayFacts,
  type DepositToken,
  type DepositTokens,
  type PortalCapacityState,
  type RecordSet,
  type SipaDeposit,
} from "@obsidion/front-core"
import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { depositLimits, openDeposit, spottedProblem, type DepositReads } from "../src/app/deposit"
import {
  openHeldAddress,
  type AddressWatch,
  type HeldAddress,
  type HeldAddressState,
} from "../src/app/sipa"
import type { DepositLimits } from "../src/protocol"

const DAI = 10n ** 18n
const NOW = 1_800_000_000_000
const dai: DepositToken = {
  address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  symbol: "DAI",
  decimals: 18,
  settlesIn: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  swapped: false,
}
/** Swapped into DAI before the deposit. */
const usdc: DepositToken = {
  address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  symbol: "USDC",
  decimals: 6,
  settlesIn: dai.address,
  swapped: true,
}
const tokens: DepositTokens = { options: [dai, usdc], offered: [dai, usdc], settlement: dai }
const quote = (over: Partial<DepositDisplayFacts> = {}): DepositDisplayFacts => ({
  fee: "0.5",
  token: dai.address,
  sweepFeeAtomic: DAI / 2n,
  txAmountCap: 10_000n * DAI,
  ...over,
})
const key = {
  chainId: 1,
  portal: "0x1111111111111111111111111111111111111111",
  token: dai.address,
} as const
const snapshot = (availableAtomic: bigint): PortalCapacitySnapshot => ({
  chainId: 1,
  portal: key.portal,
  token: key.token,
  decimals: 18,
  blockNumber: 10n,
  blockTimestamp: BigInt(NOW / 1000),
  rateAtomicPerSecond: (50_000n * DAI) / 86_400n,
  globalLimitAtomic: 50_000n * DAI,
  availableAtomic,
  txAmountCapAtomic: 5_166n * DAI,
})
/** A fresh read of a bucket holding `available`, as an address sees it: no amount named. */
const bucket = (available: bigint): CapacityEligibility =>
  evaluateCapacityEligibility({
    state: { status: "fresh", key, snapshot: snapshot(available), fetchedAt: NOW - 1_000 },
    required: { status: "unknown" },
    now: NOW,
  })
const unread: CapacityEligibility = evaluateCapacityEligibility({
  state: {
    status: "unavailable",
    key,
    error: new Error("rpc down"),
    failedAt: NOW,
  } as PortalCapacityState,
  required: { status: "unknown" },
  now: NOW,
})
const limitsOf = (over: Partial<Parameters<typeof depositLimits>[0]> = {}) =>
  depositLimits({
    coin: dai,
    tokens,
    quote: quote(),
    eligibility: bucket(20_000n * DAI),
    nowSeconds: NOW / 1000,
    ...over,
  })
const dais = (whole: bigint, extra = 0n) => ({
  atomic: (whole * DAI + extra).toString(),
  decimals: 18,
})

describe("a coin's limits", () => {
  it("allows the published limit when the bucket holds more, and keeps one whole coin as the minimum", () => {
    expect(limitsOf()).toEqual({
      token: dai.address,
      minimum: dais(1n),
      limitNow: dais(5_000n),
      fee: dais(0n, DAI / 2n),
      capacity: "ok",
    })
  })

  it("bounds the limit by what a low bucket can still take, the fee on top", () => {
    const limits = limitsOf({ eligibility: bucket(300n * DAI) })
    expect(limits.capacity).toBe("low")
    expect(limits.limitNow).toEqual(dais(300n, DAI / 2n))
  })

  it("allows nothing while the bucket is empty", () => {
    const limits = limitsOf({ eligibility: bucket(0n) })
    expect(limits).toMatchObject({ capacity: "none", limitNow: dais(0n) })
  })

  it("bounds the limit by the transaction cap, which counts the credit after the fee", () => {
    expect(limitsOf({ quote: quote({ txAmountCap: 1_000n * DAI }) }).limitNow).toEqual(
      dais(1_000n, DAI / 2n),
    )
  })

  it("keeps the cap-bound limit, and calls capacity unknown, when the bucket can't be read", () => {
    const limits = limitsOf({ eligibility: unread, quote: quote({ txAmountCap: 1_000n * DAI }) })
    expect(limits).toMatchObject({ capacity: "unknown", limitNow: dais(1_000n, DAI / 2n) })
  })

  it("bounds a swapped coin by the published limit alone, in its own units, and its fee in the settlement's", () => {
    const limits = limitsOf({ coin: usdc, eligibility: bucket(300n * DAI) })
    expect(limits).toMatchObject({
      token: usdc.address,
      minimum: { atomic: "1000000", decimals: 6 },
      limitNow: { atomic: (5_000n * 10n ** 6n).toString(), decimals: 6 },
      fee: dais(0n, DAI / 2n),
      capacity: "low",
    })
  })

  it("counts the arrival on the rollup's slot grid, and leaves it out without one", () => {
    const grid = { l1GenesisTime: NOW / 1000 - 3_600, slotDuration: 36 }
    expect(limitsOf({ grid }).arrivalMinutes).toBeGreaterThanOrEqual(3)
    expect(limitsOf()).not.toHaveProperty("arrivalMinutes")
  })
})

describe("why spotted funds wait", () => {
  const problemOf = (heldRow: bigint, over: Partial<Parameters<typeof spottedProblem>[0]> = {}) =>
    spottedProblem({
      coin: dai,
      tokens,
      quote: quote(),
      eligibility: bucket(20_000n * DAI),
      heldRow,
      ...over,
    })

  it("says nothing of funds one deposit carries and the capacity takes", () => {
    expect(problemOf(5_000n * DAI)).toBeUndefined()
  })

  it("says limit over what one deposit carries, whatever the capacity", () => {
    expect(problemOf(5_001n * DAI)).toBe("limit")
    expect(problemOf(5_001n * DAI, { eligibility: bucket(0n) })).toBe("limit")
  })

  it("says capacity over what the capacity takes now, or while it is empty", () => {
    expect(problemOf(400n * DAI, { eligibility: bucket(300n * DAI) })).toBe("capacity")
    expect(problemOf(1n * DAI, { eligibility: bucket(0n) })).toBe("capacity")
  })

  it("says nothing of capacity it can't read", () => {
    expect(problemOf(4_000n * DAI, { eligibility: unread })).toBeUndefined()
  })

  it("counts a swapped coin's funds, held in its row's units, in the coin's own", () => {
    expect(problemOf(5_000n * DAI, { coin: usdc })).toBeUndefined()
    expect(problemOf(5_001n * DAI, { coin: usdc })).toBe("limit")
  })
})

/** Reads whose coins are a real query entry over `load`, and whose limits answer `limits`. */
function reads(
  load: () => Promise<DepositTokens>,
  limits: (token: string) => Promise<DepositLimits> = (token) =>
    Promise.resolve(limitsOf({ coin: tokens.offered.find((t) => t.address === token)! })),
  spotted: DepositReads["spotted"] = () => Promise.resolve({ fee: 0n }),
): DepositReads {
  const query = queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })
  return {
    coins: query<[], DepositTokens>("depositTokens", {
      load,
      retry: { baseMs: 5_000, maxMs: 300_000 },
    })(),
    limits,
    spotted,
  }
}

const IDLE: HeldAddressState = { handingOut: false, capped: false }

/** An account's held address over `state`, whose hand-out and drop count their calls. */
function holder(state = memoryStore<HeldAddressState>(IDLE)) {
  const calls = { handOut: 0, drop: 0 }
  const address: HeldAddress = {
    state: state.readonly,
    handOut: async () => void calls.handOut++,
    drop: async () => void calls.drop++,
  }
  return { state, address, calls }
}

/**
 * An account's reads of its addresses: `observedAt` counts who watches it, and a check lands a read
 * unless `landing` is off.
 */
function watcher() {
  const at = memoryStore<number | undefined>(undefined)
  const counts = { watchers: 0, checks: 0, watchedChecks: 0 }
  let landing = true
  const observedAt = liveStore<number | undefined>(undefined, {
    whileSubscribed(set) {
      counts.watchers++
      const off = at.subscribe(() => set(at.get()))
      set(at.get())
      return () => {
        off()
        counts.watchers--
      }
    },
  })
  const watch: AddressWatch = {
    observedAt,
    async check() {
      counts.checks++
      if (counts.watchers > 0) counts.watchedChecks++
      if (landing) at.set((at.get() ?? 0) + 1)
    },
  }
  return {
    watch,
    counts,
    /** A pass read the chain at `ms`. */
    read: (ms: number) => at.set(ms),
    lands: (on: boolean) => void (landing = on),
  }
}

/** The slice as the app hears it. */
function following(
  held: DepositReads | (() => never),
  account = holder(),
  records = memoryStore<RecordSet<SipaDeposit>>({ records: [], loaded: true, failed: false }),
  watch = watcher().watch,
) {
  const slice = openDeposit({
    reads: typeof held === "function" ? held : () => held,
    address: () => account.address,
    held: account.state,
    records,
    watching: () => watch,
    failureOf: toFailure,
  })
  // The app's bridge follows the state for the page's life.
  stops.push(slice.state.subscribe(() => {}))
  return { slice, last: () => slice.state.get() }
}
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
})

describe("the deposit slice", () => {
  it("stays absent until a screen asks, then lists the coins Main offers", async () => {
    const { slice, last } = following(reads(() => Promise.resolve(tokens)))
    expect(last()).toBeUndefined()
    expect(await slice.act({ action: "coins" })).toBeNull()
    await vi.waitFor(() =>
      expect(last()?.coins).toEqual([
        { token: dai.address, symbol: "DAI", decimals: 18, settlesIn: dai.address, swapped: false },
        { token: usdc.address, symbol: "USDC", decimals: 6, settlesIn: dai.address, swapped: true },
      ]),
    )
  })

  it("shows an unreadable table as the failure, and the coins once the retry reads it", async () => {
    vi.useFakeTimers()
    const unrouted = "the forwarding table routes no deposit sweep"
    const answers = [
      () => Promise.reject(new WalletError("config.invalid", unrouted)),
      () => Promise.resolve(tokens),
    ]
    const { slice, last } = following(reads(() => answers.shift()!()))
    await slice.act({ action: "coins" })
    await vi.advanceTimersByTimeAsync(0)
    expect(last()).toEqual({ failure: { code: "config.invalid", detail: unrouted } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(last()?.failure).toBeUndefined()
    expect(last()?.coins).toHaveLength(2)
  })

  it("shows the limits of the coin asked for last, whatever order the reads land in", async () => {
    let landFirst!: () => void
    const first = new Promise<void>((resolve) => (landFirst = resolve))
    const { slice, last } = following(
      reads(
        () => Promise.resolve(tokens),
        async (token) => {
          if (token === dai.address) await first
          return limitsOf({ coin: tokens.offered.find((t) => t.address === token)! })
        },
      ),
    )
    const slow = slice.act({ action: "limits", token: dai.address })
    await slice.act({ action: "limits", token: usdc.address })
    landFirst()
    await slow
    expect(last()?.limits?.token).toBe(usdc.address)
  })

  it("keeps a failed limits read as the failure, until the next action clears it", async () => {
    const answers = [
      () => Promise.reject(new WalletError("scan.incomplete")),
      () => Promise.resolve(limitsOf()),
    ]
    const { slice, last } = following(
      reads(
        () => Promise.resolve(tokens),
        () => answers.shift()!(),
      ),
    )
    await slice.act({ action: "limits", token: dai.address })
    expect(last()?.failure).toEqual({ code: "scan.incomplete" })
    await slice.act({ action: "limits", token: dai.address })
    expect(last()?.failure).toBeUndefined()
    expect(last()?.limits?.capacity).toBe("ok")
  })

  it.each([{ action: "recheck", sipaAddress: "0x01" }] as const)(
    "refuses $action, which no issue serves yet, and leaves the slice as it was",
    async (action) => {
      const { slice, last } = following(reads(() => Promise.resolve(tokens)))
      await expect(slice.act(action)).rejects.toMatchObject({ code: "invariant" })
      expect(last()).toBeUndefined()
    },
  )

  it("refuses every action while no account is signed in", async () => {
    const { slice } = following(() => {
      throw new WalletError("invariant", "no account is signed in")
    })
    await expect(slice.act({ action: "coins" })).rejects.toMatchObject({ code: "invariant" })
  })
})

describe("the deposit slice's address", () => {
  const SIPA = "0x00000000000000000000000000000000000000aa"
  const SHOWN = { address: SIPA, name: "ada.zk.money", source: "derived" } as const
  const withBroadcast = (broadcast: Partial<NonNullable<SipaDeposit["broadcast"]>>) =>
    ({
      records: [
        {
          sipaAddress: SIPA,
          phase: "broadcast",
          amount: "0",
          broadcast: {
            kind: "deposit",
            source: { type: "slot" },
            createdAt: 1,
            failures: 0,
            ...broadcast,
          },
        } as unknown as SipaDeposit,
      ],
      loaded: true,
      failed: false,
    } satisfies RecordSet<SipaDeposit>)

  it("hands out an address, and says where its broadcast stands as the records hold it", async () => {
    const account = holder()
    const records = memoryStore(withBroadcast({ state: "queued" }))
    const { slice, last } = following(
      reads(() => Promise.resolve(tokens)),
      account,
      records,
    )
    expect(await slice.act({ action: "address" })).toBeNull()
    expect(account.calls.handOut).toBe(1)
    account.state.set({ handingOut: true, capped: false })
    expect(last()?.handingOut).toBe(true)
    expect(last()?.address).toBeUndefined()
    account.state.set({ ...IDLE, address: SHOWN })
    expect(last()?.handingOut).toBeUndefined()
    expect(last()?.address).toEqual({
      ...SHOWN,
      broadcast: { state: "queued" },
      phase: "ready",
    })
    records.set(withBroadcast({ state: "proving" }))
    expect(last()?.address?.broadcast).toEqual({ state: "proving" })
    // A failed attempt is tried again, after what it waits for.
    records.set(
      withBroadcast({
        state: "queued",
        failures: 1,
        failure: { code: "unknown" },
        wait: "balanceMove",
      }),
    )
    expect(last()?.address?.broadcast).toEqual({
      state: "queued",
      failed: true,
      wait: "balanceMove",
    })
    records.set(withBroadcast({ state: "landed" }))
    expect(last()?.address?.broadcast).toEqual({ state: "landed" })
  })

  it("shows the address the account holds from its sign-in, before any screen asks", () => {
    const account = holder(memoryStore<HeldAddressState>({ ...IDLE, address: SHOWN }))
    const { last } = following(
      reads(() => Promise.resolve(tokens)),
      account,
    )
    expect(last()).toEqual({
      address: { ...SHOWN, broadcast: { state: "queued" }, phase: "ready" },
    })
  })

  it("never says a landed address is queued after a relaunch, before the records are read", async () => {
    const db = openDatabase(memoryBackend())
    const holding = (records: ReadonlyStore<RecordSet<SipaDeposit>>) =>
      openHeldAddress({
        db,
        records,
        addresses: { depositAddress: async () => ({ ...SHOWN, address: SIPA as `0x${string}` }) },
        tag: "ada",
        account: "0x01",
        now: Date.now,
      })
    await holding(memoryStore(withBroadcast({ state: "landed" }))).handOut()
    const records = memoryStore<RecordSet<SipaDeposit>>({
      records: [],
      loaded: false,
      failed: false,
    })
    const relaunched = holding(records)
    const deposits = reads(() => Promise.resolve(tokens))
    const slice = openDeposit({
      reads: () => deposits,
      address: () => relaunched,
      held: relaunched.state,
      records,
      watching: () => watcher().watch,
      failureOf: toFailure,
    })
    const said: unknown[] = []
    stops.push(slice.state.subscribe(() => void said.push(slice.state.get()?.address?.broadcast)))
    await vi.waitFor(() => expect(slice.state.get()?.address?.address).toBe(SIPA))
    expect(slice.state.get()?.address).not.toHaveProperty("broadcast")
    records.set(withBroadcast({ state: "landed" }))
    expect(slice.state.get()?.address?.broadcast).toEqual({ state: "landed" })
    expect(said).not.toContainEqual({ state: "queued" })
  })

  it("says a hand-out waits for the last addresses to publish, and why one failed", async () => {
    const account = holder()
    const { slice, last } = following(
      reads(() => Promise.resolve(tokens)),
      account,
    )
    await slice.act({ action: "address" })
    account.state.set({ ...IDLE, capped: true })
    expect(last()).toMatchObject({ capped: true })
    expect(last()?.failure).toBeUndefined()
    account.state.set({ ...IDLE, failure: new WalletError("deposit.broadcastFailed") })
    expect(last()?.capped).toBeUndefined()
    expect(last()?.failure).toEqual({ code: "deposit.broadcastFailed" })
  })

  it("lets the held address go", async () => {
    const account = holder(memoryStore<HeldAddressState>({ ...IDLE, address: SHOWN }))
    const { slice, last } = following(
      reads(() => Promise.resolve(tokens)),
      account,
    )
    expect(await slice.act({ action: "dropAddress" })).toBeNull()
    expect(account.calls.drop).toBe(1)
    account.state.set(IDLE)
    expect(last()?.address).toBeUndefined()
  })
})

describe("the deposit slice's watch", () => {
  const SIPA = "0x00000000000000000000000000000000000000aa"
  const SHOWN = { address: SIPA, name: "ada.zk.money", source: "pool" } as const
  /** The held address's record: handed out, then funded, swept and claimed as `over` says. */
  const recordOf = (over: Partial<SipaDeposit> = {}) =>
    ({
      records: [
        {
          sipaAddress: SIPA,
          phase: "resolved",
          amount: "0",
          tokenSymbol: "DAI",
          ...over,
        } as unknown as SipaDeposit,
      ],
      loaded: true,
      failed: false,
    } satisfies RecordSet<SipaDeposit>)
  const funded = (whole: bigint) => ({
    heldBalance: (whole * DAI).toString(),
    tokenAddress: dai.address,
    tokenDecimals: 18,
    observedFrom: "10",
  })
  const claimed = {
    ...funded(0n),
    phase: "claimed",
    amount: "24.75",
    netAmount: ((24_750n * DAI) / 1_000n).toString(),
    fee: (DAI / 4n).toString(),
    claimedInboxIndexes: ["7"],
    pendingSweeps: [],
  } as const

  /** The slice over an account holding `SHOWN`, its records and its reads of the chain. */
  const watching = (
    records = memoryStore(recordOf()),
    spotted: DepositReads["spotted"] = () => Promise.resolve({ fee: 0n }),
  ) => {
    const chain = watcher()
    const account = holder(memoryStore<HeldAddressState>({ ...IDLE, address: SHOWN }))
    const following_ = following(
      reads(() => Promise.resolve(tokens), undefined, spotted),
      account,
      records,
      chain.watch,
    )
    return { ...following_, chain, records, account }
  }

  it("reads the held address every few seconds only while a screen watches, and says what it holds", async () => {
    const { slice, last, chain } = watching(
      memoryStore(recordOf({ heldBalance: "0", observedFrom: "10" })),
    )
    expect(chain.counts.watchers).toBe(0)
    expect(await slice.act({ action: "watch", on: true })).toBeNull()
    expect(chain.counts.watchers).toBe(1)
    await vi.waitFor(() => expect(last()?.watch).toBeDefined())
    // Before funds name a token, the address counts in the deployment's.
    expect(last()?.watch).toEqual({ held: { ...dais(0n), token: dai.address } })
    chain.read(1_000)
    expect(last()?.watch).toEqual({ held: { ...dais(0n), token: dai.address }, readAt: 1_000 })
    await slice.act({ action: "watch", on: false })
    expect(chain.counts.watchers).toBe(0)
    expect(last()?.watch).toBeUndefined()
  })

  it("shows no read time for an address the rail has not read yet", async () => {
    const { slice, last, chain } = watching()
    await slice.act({ action: "watch", on: true })
    chain.read(1_000)
    await vi.waitFor(() => expect(last()?.watch).toBeDefined())
    expect(last()?.watch).not.toHaveProperty("readAt")
  })

  it("says the funds were spotted, then that they arrived, as the records hold them", () => {
    const { last, records } = watching()
    expect(last()?.address).toMatchObject({ phase: "ready" })
    expect(last()?.address).not.toHaveProperty("spotted")
    records.set(recordOf(funded(25n)))
    expect(last()?.address).toMatchObject({
      phase: "spotted",
      spotted: { ...dais(25n), token: dai.address },
    })
    // Swept off the address, the deposit still waits for its claim.
    records.set(
      recordOf({
        ...funded(0n),
        phase: "pendingClaim",
        amount: "25",
        pendingSweeps: [{ inboxIndex: "7" }],
      } as never),
    )
    expect(last()?.address).toMatchObject({
      phase: "spotted",
      spotted: { ...dais(25n), token: dai.address },
    })
    records.set(recordOf(claimed as never))
    expect(last()?.address).toMatchObject({
      phase: "arrived",
      spotted: { ...dais(25n), token: dai.address },
    })
  })

  it("says why spotted funds wait, read once for each balance the address holds and again on a check", async () => {
    const problem = vi.fn<DepositReads["spotted"]>(() =>
      Promise.resolve({ problem: "capacity", fee: 0n }),
    )
    const { slice, last, chain, records } = watching(memoryStore(recordOf()), problem)
    await slice.act({ action: "watch", on: true })
    expect(problem).not.toHaveBeenCalled()
    records.set(recordOf(funded(400n)))
    chain.read(1_000)
    await vi.waitFor(() => expect(last()?.address?.problem).toBe("capacity"))
    expect(problem).toHaveBeenCalledWith(dai.address, 400n * DAI)
    chain.read(2_000)
    await Promise.resolve()
    expect(problem).toHaveBeenCalledTimes(1)
    await slice.act({ action: "check" })
    expect(problem).toHaveBeenCalledTimes(2)
    // A different balance is a different question: the old answer isn't shown for it.
    records.set(recordOf(funded(500n)))
    expect(last()?.address?.problem).toBeUndefined()
    records.set(recordOf(claimed as never))
    expect(last()?.address).not.toHaveProperty("problem")
  })

  it("says what spotted funds bring after the fee and about when, then what the balance received", async () => {
    const { slice, last, chain, records } = watching(memoryStore(recordOf()), () =>
      Promise.resolve({ fee: DAI / 4n, arrivalMinutes: 6 }),
    )
    await slice.act({ action: "watch", on: true })
    records.set(recordOf(funded(25n)))
    chain.read(1_000)
    await vi.waitFor(() => expect(last()?.address?.arrivalMinutes).toBe(6))
    expect(last()?.address).toMatchObject({
      phase: "spotted",
      arriving: { ...dais(24n, (3n * DAI) / 4n), token: dai.address },
    })
    // Swept, the sweep's own figure counts.
    records.set(
      recordOf({
        ...funded(0n),
        phase: "pendingClaim",
        amount: "24.8",
        netAmount: ((248n * DAI) / 10n).toString(),
        fee: (DAI / 5n).toString(),
        pendingSweeps: [{ inboxIndex: "7" }],
      } as never),
    )
    expect(last()?.address).toMatchObject({
      phase: "spotted",
      arriving: { ...dais(24n, (8n * DAI) / 10n), token: dai.address },
      arrivalMinutes: 6,
    })
    records.set(recordOf(claimed as never))
    expect(last()?.address).toMatchObject({
      phase: "arrived",
      arrived: { ...dais(24n, (3n * DAI) / 4n), token: dai.address },
    })
    expect(last()?.address).not.toHaveProperty("arriving")
    expect(last()?.address).not.toHaveProperty("arrivalMinutes")
  })

  it("says what reached the address arrived while the sweep's fee is unknown", () => {
    const { last } = watching(
      memoryStore(
        recordOf({
          ...funded(0n),
          phase: "claimed",
          amount: "25",
          claimedInboxIndexes: ["7"],
        } as never),
      ),
    )
    expect(last()?.address).toMatchObject({
      phase: "arrived",
      arrived: { ...dais(25n), token: dai.address },
    })
  })

  it("promises no figure for a coin the address swaps until the swap runs", async () => {
    const { slice, last, chain, records } = watching(memoryStore(recordOf()), () =>
      Promise.resolve({ fee: DAI / 4n, arrivalMinutes: 6 }),
    )
    await slice.act({ action: "watch", on: true })
    records.set(recordOf({ ...funded(25n), rowToken: dai.address } as never))
    chain.read(1_000)
    await vi.waitFor(() => expect(last()?.address?.arrivalMinutes).toBe(6))
    expect(last()?.address).not.toHaveProperty("arriving")
  })

  it("never shows a read of one address for another", async () => {
    const OTHER = "0x00000000000000000000000000000000000000bb"
    const read = vi.fn<DepositReads["spotted"]>(() =>
      Promise.resolve({ problem: "capacity", fee: DAI / 4n, arrivalMinutes: 6 }),
    )
    const records = memoryStore(recordOf(funded(400n)))
    const { slice, last, chain, account } = watching(records, read)
    await slice.act({ action: "watch", on: true })
    chain.read(1_000)
    await vi.waitFor(() => expect(last()?.address?.problem).toBe("capacity"))
    read.mockImplementation(() => new Promise(() => {}))
    // The same funds at the next address are read afresh.
    records.set(recordOf({ sipaAddress: OTHER, ...funded(400n) } as never))
    account.state.set({ ...IDLE, address: { ...SHOWN, address: OTHER } })
    chain.read(2_000)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(last()?.address).toMatchObject({ address: OTHER, phase: "spotted" })
    for (const key of ["problem", "arriving", "arrivalMinutes"])
      expect(last()?.address).not.toHaveProperty(key)
  })

  it("says a check's read didn't land, until a read does, and holds the reads only for the check", async () => {
    const { slice, last, chain } = watching(
      memoryStore(recordOf({ heldBalance: "0", observedFrom: "10" })),
    )
    await slice.act({ action: "check" })
    expect(chain.counts).toMatchObject({ checks: 1, watchedChecks: 1, watchers: 0 })
    await slice.act({ action: "watch", on: true })
    chain.lands(false)
    await slice.act({ action: "check" })
    await vi.waitFor(() => expect(last()?.watch?.failed).toBe(true))
    chain.read(5_000)
    expect(last()?.watch).not.toHaveProperty("failed")
    expect(last()?.watch?.readAt).toBe(5_000)
  })
})
