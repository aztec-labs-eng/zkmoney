import { createPace } from "@obsidion/core/cadence"
import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  evaluateCapacityEligibility,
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
import { depositLimits, openDeposit, type DepositReads } from "../src/app/deposit"
import { openHeldAddress, type HeldAddress, type HeldAddressState } from "../src/app/sipa"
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

/** Reads whose coins are a real query entry over `load`, and whose limits answer `limits`. */
function reads(
  load: () => Promise<DepositTokens>,
  limits: (token: string) => Promise<DepositLimits> = (token) =>
    Promise.resolve(limitsOf({ coin: tokens.offered.find((t) => t.address === token)! })),
): DepositReads {
  const query = queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })
  return {
    coins: query<[], DepositTokens>("depositTokens", {
      load,
      retry: { baseMs: 5_000, maxMs: 300_000 },
    })(),
    limits,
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

/** The slice as the app hears it. */
function following(
  held: DepositReads | (() => never),
  account = holder(),
  records = memoryStore<RecordSet<SipaDeposit>>({ records: [], loaded: true, failed: false }),
) {
  const slice = openDeposit({
    reads: typeof held === "function" ? held : () => held,
    address: () => account.address,
    held: account.state,
    records,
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

  it.each([
    { action: "watch", on: true },
    { action: "check" },
    { action: "recheck", sipaAddress: "0x01" },
  ] as const)(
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
