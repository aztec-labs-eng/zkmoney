import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { EARN_RELEASE_DELAYED_MS } from "../../src/core/services/earn/earnMoveView"
import { createMockEarnService } from "../../src/core/services/earn/MockEarnService"
import { EARN_MOCK_APY } from "../../src/core/services/earn/mockProfiles"
import {
  EARN_PREFERENCES_DEFAULTS,
  EARN_PREFERENCES_STORAGE_KEY,
  EarnPreferencesStore,
} from "../../src/core/services/earn/EarnPreferencesStore"
import type {
  EarnCapabilities,
  EarnHealth,
  EarnMove,
  EarnMoveKind,
  EarnMovePhase,
  EarnPosition,
  EarnQuote,
  EarnRate,
  EarnService,
  EarnSnapshot,
} from "../../src/core/services/earn/types"
import {
  EARN_ESTIMATE_TICK_MS,
  EARN_PENDING_TICK_MS,
  EarnServiceProvider,
  useEarn,
  useEarnPreferences,
  useEarnService,
} from "../../src/hooks/useEarn"

const WAD = 10n ** 18n
const T0 = 1_700_000_000_000
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const TOKEN = { l2Address: "0xabc", symbol: "zk-sUSDS", decimals: 18 }
const RATE: EarnRate = { ssrRay: 10n ** 27n, apy: 0.055, readAt: T0 }
const OK: EarnHealth = { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: T0 }

const CAPS: EarnCapabilities = {
  exitToL1: true,
  rawSusds: true,
  recurring: false,
  centsSweep: false,
  liveEstimate: true,
  growthFigure: true,
  movesFunds: false,
}

/** Shares at $1.00, read now, cost basis equal to value. */
function position(sharesAtomic: bigint): EarnPosition {
  return {
    token: TOKEN,
    sharesAtomic,
    sharePriceAtomic: WAD,
    valueAtomic: sharesAtomic,
    costBasisAtomic: sharesAtomic,
    readAt: Date.now(),
    live: true,
  }
}

function hydratedSnapshot(sharesAtomic: bigint): EarnSnapshot {
  return { position: position(sharesAtomic), rate: RATE, health: OK, hydrated: true }
}

let seq = 0

function move(kind: EarnMoveKind, phase: EarnMovePhase): EarnMove {
  return {
    id: `earn_${++seq}`,
    kind,
    phase,
    startTime: Date.now(),
    phaseEnteredAt: Date.now(),
    inputAtomic: 1000n * WAD,
    inputSymbol: kind === "stake" ? "DAI" : TOKEN.symbol,
    inputDecimals: 18,
    recipient: RECIPIENT,
    hashes: {},
  }
}

/**
 * A stand-in for the instant mock: `start()` hydrates the snapshot and `stake()` claims its move
 * and books the position, each on a `setTimeout(0)` chain, so `advanceTimersByTime(1)` settles
 * them. Everything else is the least the port needs.
 */
class FakeEarnService implements EarnService {
  started = 0
  stopped = 0
  private moves: EarnMove[] = []
  private snapshot: EarnSnapshot = { position: null, rate: null, health: OK, hydrated: false }
  private readonly listListeners = new Set<(records: EarnMove[]) => void>()
  private readonly snapshotListeners = new Set<() => void>()
  private loadPromise: Promise<void> | null = null

  constructor(readonly capabilities: EarnCapabilities = CAPS) {}

  load(): Promise<void> {
    return (this.loadPromise ??= Promise.resolve())
  }

  list(): EarnMove[] {
    return this.moves
  }

  onListChanged(listener: (records: EarnMove[]) => void): () => void {
    this.listListeners.add(listener)
    return () => {
      this.listListeners.delete(listener)
    }
  }

  getSnapshot(): EarnSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.snapshotListeners.add(listener)
    return () => {
      this.snapshotListeners.delete(listener)
    }
  }

  async refresh(): Promise<void> {}

  start(): () => void {
    this.started++
    if (!this.snapshot.hydrated) setTimeout(() => this.setSnapshot(hydratedSnapshot(0n)), 0)
    return () => {
      this.stopped++
    }
  }

  get(moveId: string): EarnMove | undefined {
    return this.moves.find((m) => m.id === moveId)
  }

  async quote(): Promise<EarnQuote> {
    throw new Error("not under test")
  }

  async stake(inputDaiAtomic: bigint): Promise<EarnMove> {
    const submitted: EarnMove = { ...move("stake", "submitting"), inputAtomic: inputDaiAtomic }
    this.setMoves([...this.moves, submitted])
    setTimeout(() => {
      const claimed: EarnMove = {
        ...submitted,
        phase: "claimed",
        phaseEnteredAt: Date.now(),
        endTime: Date.now(),
      }
      this.setMoves(this.moves.map((m) => (m.id === submitted.id ? claimed : m)))
      const shares = (this.snapshot.position?.sharesAtomic ?? 0n) + inputDaiAtomic
      this.setSnapshot(hydratedSnapshot(shares))
    }, 0)
    return submitted
  }

  async exitToL2(): Promise<EarnMove> {
    throw new Error("not under test")
  }

  async exitToL1(): Promise<EarnMove> {
    throw new Error("not under test")
  }

  async checkAgain(): Promise<void> {}

  async runExit(): Promise<void> {}

  /** Test control: the snapshot as an adapter would publish it. */
  setSnapshot(next: EarnSnapshot): void {
    this.snapshot = next
    for (const listener of this.snapshotListeners) listener()
  }

  /** Test control: hold a move at a phase with no timer behind it. */
  push(next: EarnMove): void {
    this.setMoves([...this.moves, next])
  }

  /** Test control: rewrite one move in place. */
  patch(moveId: string, patch: Partial<EarnMove>): void {
    this.setMoves(this.moves.map((m) => (m.id === moveId ? { ...m, ...patch } : m)))
  }

  private setMoves(next: EarnMove[]): void {
    this.moves = next
    for (const listener of this.listListeners) listener(next)
  }
}

function wrapperFor(service: EarnService | null) {
  return ({ children }: { children: ReactNode }) => (
    <EarnServiceProvider service={service}>{children}</EarnServiceProvider>
  )
}

const tick = (ms: number) => act(async () => vi.advanceTimersByTime(ms))
/** The async variant lets the mock's storage writes settle between its timers. */
const tickAsync = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  EarnPreferencesStore.resetForTests()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("useEarnService", () => {
  it("is null outside a provider and under a provider with no rail", () => {
    expect(renderHook(() => useEarnService()).result.current).toBeNull()
    const { result } = renderHook(() => useEarnService(), { wrapper: wrapperFor(null) })
    expect(result.current).toBeNull()
  })

  it("returns the provided service", () => {
    const service = new FakeEarnService()
    const { result } = renderHook(() => useEarnService(), { wrapper: wrapperFor(service) })
    expect(result.current).toBe(service)
  })
})

describe("EarnServiceProvider", () => {
  it("starts the service on mount and stops it on unmount", () => {
    const service = new FakeEarnService()
    const { unmount } = renderHook(() => useEarnService(), { wrapper: wrapperFor(service) })
    expect(service.started).toBe(1)
    expect(service.stopped).toBe(0)
    unmount()
    expect(service.stopped).toBe(1)
  })

  it("stops the old service and starts the new one when the service changes", () => {
    const first = new FakeEarnService()
    const second = new FakeEarnService()
    const { rerender, unmount } = render(
      <EarnServiceProvider service={first}>{null}</EarnServiceProvider>,
    )
    rerender(<EarnServiceProvider service={second}>{null}</EarnServiceProvider>)
    expect(first.stopped).toBe(1)
    expect(second.started).toBe(1)
    rerender(<EarnServiceProvider service={null}>{null}</EarnServiceProvider>)
    expect(second.stopped).toBe(1)
    unmount()
    expect(first.started + second.started).toBe(2)
  })
})

describe("useEarn", () => {
  it("throws without a provider service", () => {
    expect(() => renderHook(() => useEarn())).toThrow(/EarnServiceProvider/)
  })

  it("hydrates, then reports a funded position once an instant stake settles", async () => {
    const service = new FakeEarnService()
    const { result } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    expect(result.current.service).toBe(service)
    expect(result.current.hydrated).toBe(false)
    expect(result.current.summary.funded).toBe(false)
    expect(result.current.summary.apyLabel).toBeNull()

    await tick(1)
    expect(result.current.hydrated).toBe(true)
    expect(result.current.summary.apyLabel).toBe("5.5% APY")
    expect(result.current.summary.funded).toBe(false)
    expect(result.current.summary.canStake).toBe(true)
    expect(result.current.summary.canExit).toBe(false)

    await act(async () => {
      await service.stake(1000n * WAD)
    })
    // Headline unchanged while the move is still in Home.
    expect(result.current.moves.map((m) => m.phase)).toEqual(["submitting"])
    expect(result.current.summary.pending).toHaveLength(1)
    expect(result.current.summary.funded).toBe(false)
    expect(result.current.summary.valueAtomic).toBe(0n)

    await tick(1)
    expect(result.current.moves.map((m) => m.phase)).toEqual(["claimed"])
    expect(result.current.summary.pending).toHaveLength(0)
    expect(result.current.summary.funded).toBe(true)
    expect(result.current.summary.valueAtomic).toBe(1000n * WAD)
    expect(result.current.summary.canExit).toBe(true)
  })

  it("stays unhydrated until both the move list and the snapshot have been read", async () => {
    const service = new FakeEarnService()
    service.setSnapshot(hydratedSnapshot(0n))
    const { result } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    expect(result.current.snapshot.hydrated).toBe(true)
    expect(result.current.hydrated).toBe(false)
    await act(async () => {})
    expect(result.current.hydrated).toBe(true)
  })

  it("ticks every 120 ms while funded under a live estimate", async () => {
    const service = new FakeEarnService()
    service.setSnapshot(hydratedSnapshot(1000n * WAD))
    const { result } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    const before = result.current.now
    expect(result.current.summary.estimatedValueAtomic).toBe(1000n * WAD)

    await tick(EARN_ESTIMATE_TICK_MS - 1)
    expect(result.current.now).toBe(before)
    await tick(1)
    expect(result.current.now - before).toBe(EARN_ESTIMATE_TICK_MS)
    expect(result.current.summary.estimatedValueAtomic).toBeGreaterThan(1000n * WAD)
  })

  it("ticks once a second while a move is pending, and not at all once it settles", async () => {
    const service = new FakeEarnService()
    service.setSnapshot(hydratedSnapshot(0n))
    const pending = move("stake", "finalizing_l1")
    service.push(pending)
    const { result } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    const before = result.current.now
    expect(result.current.summary.inTransitToEarnAtomic).toBe(1000n * WAD)

    await tick(EARN_PENDING_TICK_MS - 1)
    expect(result.current.now).toBe(before)
    await tick(1)
    expect(result.current.now - before).toBe(EARN_PENDING_TICK_MS)

    act(() => service.patch(pending.id, { phase: "claimed", endTime: Date.now() }))
    const settledAt = result.current.now
    expect(result.current.summary.pending).toHaveLength(0)
    await tick(5 * EARN_PENDING_TICK_MS)
    expect(result.current.now).toBe(settledAt)
  })

  it("holds the clock still when funded with no live estimate and nothing pending", async () => {
    const service = new FakeEarnService({ ...CAPS, liveEstimate: false })
    service.setSnapshot(hydratedSnapshot(1000n * WAD))
    const { result } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    const before = result.current.now
    await tick(5 * EARN_PENDING_TICK_MS)
    expect(result.current.now).toBe(before)
    expect(result.current.summary.estimatedValueAtomic).toBe(1000n * WAD)
  })

  it("passes the connected L1 address through to the move views", async () => {
    const service = new FakeEarnService()
    service.setSnapshot({ ...hydratedSnapshot(0n), health: { ...OK, sky: "paused" } })
    // Raw sUSDS is offered only once the paused exit has run past the release clock.
    service.push({
      ...move("exit-l1", "finalizing_l1"),
      phaseEnteredAt: Date.now() - EARN_RELEASE_DELAYED_MS - 1,
      recipient: RECIPIENT,
    })
    const { result, rerender } = renderHook(
      ({ connectedL1Address }: { connectedL1Address?: string }) => useEarn({ connectedL1Address }),
      { wrapper: wrapperFor(service), initialProps: {} },
    )
    const exits = () => result.current.summary.pending[0].exits.map((exit) => exit.kind)
    expect(exits()).not.toContain("raw-susds")
    rerender({ connectedL1Address: RECIPIENT })
    expect(exits()).toContain("raw-susds")
  })
})

describe("useEarn over the instant mock", () => {
  it("hydrates from the mock and reports funded once an instant stake lands", async () => {
    const service = createMockEarnService(new InMemoryStorageAdapter(), {
      profile: { speed: "instant", scripts: new Set() },
      homeBalanceAtomic: () => 10_000n * WAD,
    })
    const { result, unmount } = renderHook(() => useEarn(), { wrapper: wrapperFor(service) })
    expect(result.current.hydrated).toBe(false)
    expect(result.current.summary.funded).toBe(false)

    await tickAsync(1)
    expect(result.current.hydrated).toBe(true)
    expect(result.current.snapshot.rate?.apy).toBe(EARN_MOCK_APY)
    expect(result.current.summary.apyLabel).toBe("5.5% APY")
    expect(result.current.summary.canStake).toBe(true)
    expect(result.current.summary.funded).toBe(false)
    expect(result.current.moves).toEqual([])

    await act(async () => {
      await service.stake(1000n * WAD)
    })
    await tickAsync(1)
    expect(result.current.moves.map((m) => m.phase)).toEqual(["claimed"])
    expect(result.current.summary.pending).toHaveLength(0)
    expect(result.current.summary.funded).toBe(true)
    expect(result.current.summary.canExit).toBe(true)
    // The mock books what landed net of its placeholder fees, so the position is under $1,000.
    expect(result.current.summary.valueAtomic).toBeGreaterThan(0n)
    expect(result.current.summary.valueAtomic).toBeLessThan(1000n * WAD)
    expect(result.current.summary.growthAtomic).not.toBeNull()
    // The mock says it moves no funds; the screens branch on this, never on adapter identity.
    expect(result.current.service.capabilities.movesFunds).toBe(false)
    unmount()
  })
})

describe("useEarnPreferences", () => {
  it("throws until the store has been primed with a storage adapter", () => {
    expect(() => renderHook(() => useEarnPreferences())).toThrow(/storage adapter/)
  })

  it("persists a patch through the adapter and reads it back, bigint intact", async () => {
    const storage = new InMemoryStorageAdapter()
    EarnPreferencesStore.get(storage)
    const { result } = renderHook(() => useEarnPreferences())
    expect(result.current.preferences).toEqual(EARN_PREFERENCES_DEFAULTS)

    await act(async () => {
      await result.current.setPreferences({ includeCents: true })
    })
    expect(result.current.preferences.includeCents).toBe(true)

    await act(async () => {
      await result.current.setPreferences({ monthlyTopUpAtomic: 50n * WAD })
    })
    expect(result.current.preferences).toEqual({
      includeCents: true,
      monthlyTopUpAtomic: 50n * WAD,
    })
    expect(JSON.parse((await storage.getItem(EARN_PREFERENCES_STORAGE_KEY)) ?? "null")).toEqual({
      includeCents: true,
      monthlyTopUpAtomic: (50n * WAD).toString(),
    })

    EarnPreferencesStore.resetForTests()
    const reloaded = EarnPreferencesStore.get(storage)
    await reloaded.load()
    expect(reloaded.get()).toEqual({ includeCents: true, monthlyTopUpAtomic: 50n * WAD })
  })

  it("re-renders when the store changes outside the hook", async () => {
    const store = EarnPreferencesStore.get(new InMemoryStorageAdapter())
    const { result } = renderHook(() => useEarnPreferences())
    await act(async () => {
      await store.set({ includeCents: true })
    })
    expect(result.current.preferences.includeCents).toBe(true)
  })
})

describe("EarnPreferencesStore", () => {
  it("reads defaults over a missing or malformed record", async () => {
    const storage = new InMemoryStorageAdapter()
    const empty = EarnPreferencesStore.get(storage)
    await empty.load()
    expect(empty.get()).toEqual(EARN_PREFERENCES_DEFAULTS)

    EarnPreferencesStore.resetForTests()
    await storage.setItem(EARN_PREFERENCES_STORAGE_KEY, "{not json")
    const malformed = EarnPreferencesStore.get(storage)
    await malformed.load()
    expect(malformed.get()).toEqual(EARN_PREFERENCES_DEFAULTS)

    EarnPreferencesStore.resetForTests()
    await storage.setItem(
      EARN_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ includeCents: "yes", monthlyTopUpAtomic: -5 }),
    )
    const mistyped = EarnPreferencesStore.get(storage)
    await mistyped.load()
    expect(mistyped.get()).toEqual(EARN_PREFERENCES_DEFAULTS)
  })

  it("never lets a patch sent before the first read replace the saved record", async () => {
    const storage = new InMemoryStorageAdapter()
    await storage.setItem(
      EARN_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ includeCents: true, monthlyTopUpAtomic: null }),
    )
    const store = EarnPreferencesStore.get(storage)
    await store.set({ monthlyTopUpAtomic: 5n })
    expect(store.get()).toEqual({ includeCents: true, monthlyTopUpAtomic: 5n })
    await store.set({ monthlyTopUpAtomic: null })
    expect(store.get()).toEqual({ includeCents: true, monthlyTopUpAtomic: null })
  })

  it("survives a storage read that throws", async () => {
    const storage = new InMemoryStorageAdapter()
    vi.spyOn(storage, "getItem").mockRejectedValueOnce(new Error("locked"))
    const store = EarnPreferencesStore.get(storage)
    await expect(store.load()).resolves.toBeUndefined()
    expect(store.get()).toEqual(EARN_PREFERENCES_DEFAULTS)
  })
})
