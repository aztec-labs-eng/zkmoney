/**
 * @vitest-environment jsdom
 *
 * Tests for `useActivityRowRemediation` (U11).
 *
 * Covers all plan-listed scenarios (lines 1346-1354):
 *  1.  Happy path Cancel immediately.
 *  2.  Happy path Speed Up after 20s.
 *  3.  Speed Up too early (defensive).
 *  4.  Mutual exclusion.
 *  5.  Missing record at SDK boundary (`NoPendingTxRecord`).
 *  6.  TTL eviction.
 *  7.  R6 already-mined skip.
 *  8.  Cold-launch with persisted race record.
 *  9.  Cross-nonce guard `'another-prove-in-progress'`.
 *  10. Cross-nonce guard `'draft-held'`.
 *
 * Mocks `@obsidion/proving-progress` and `@obsidion/front-core` so the hook
 * runs against synthetic event emitters and stub return values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { EventEmitter } from "events"

// ─── Module mocks ─────────────────────────────────────────────────────────

const mockProvingEmitter = new EventEmitter()
let currentOpContext: { state: "active" | "suspended"; kind: string } | undefined =
  undefined

vi.mock("@obsidion/proving-progress", () => ({
  provingProgress: {
    on: (event: string, listener: (...args: unknown[]) => void) =>
      mockProvingEmitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) =>
      mockProvingEmitter.off(event, listener),
    emit: (event: string, ...args: unknown[]) =>
      mockProvingEmitter.emit(event, ...args),
    getCurrentOperationContext: () => currentOpContext,
  },
}))

// `useTxRace` and `usePendingTx` come from front-core. Mock them so each test
// can drive their return values directly without spinning up the real
// TxLifecycleService / IPendingTxStore implementations.
let useTxRaceReturn: {
  record: { kind: "cancel" | "speedup"; terminalState: string | undefined } | null
  terminalState: string | undefined
  transitionalSignal: string | undefined
  isStillPending: boolean
} = {
  record: null,
  terminalState: undefined,
  transitionalSignal: undefined,
  isStillPending: false,
}

let usePendingTxReturn: { txHash: string; submittedAt: number } | undefined = {
  txHash: "0xOriginal",
  submittedAt: Date.now(),
}

vi.mock("@obsidion/front-core", () => ({
  useTxRace: () => useTxRaceReturn,
  usePendingTx: () => usePendingTxReturn,
}))

// `@obsidion/sdk` resolves through `pnpm.overrides` → `sdk-mobile` →
// `@obsidion/sdk-impl`, whose `dist/` is not built in the mobile-only CI job
// (`ci-mobile.yml`). The hook only reads the `QueueStatus` enum's pre-submit
// + CANCELLED string values; mock them here so vitest never has to resolve
// the real package entry.
vi.mock("@obsidion/sdk", () => ({
  QueueStatus: {
    PENDING: "pending",
    INITIALIZING: "initializing",
    SIGNING: "signing",
    SIMULATING: "simulating",
    PROVING: "proving",
    CANCELLED: "cancelled",
  },
}))

// Now (and only now) import the hook under test.
import {
  useActivityRowRemediation,
  type ActivityRowRemediationDeps,
} from "../src/hooks/useActivityRowRemediation"

// ─── Test harness ─────────────────────────────────────────────────────────

interface FakeWallet {
  proveCancel: ReturnType<typeof vi.fn>
  proveSpeedUp: ReturnType<typeof vi.fn>
  pendingTxStore: {
    get: ReturnType<typeof vi.fn>
    onUpdated: ReturnType<typeof vi.fn>
  }
}

interface FakeTxLifecycleService {
  startRace: ReturnType<typeof vi.fn>
}

function makeWallet(): FakeWallet {
  // The hook's post-submit branch waits for the persisted PendingTxRecord
  // to land before calling `proveCancel` — it calls `pendingTxStore.get`
  // and subscribes to `pendingTxStore.onUpdated`. The real store surface
  // isn't exercised here; return a sentinel record from `get` so the
  // wait resolves on the initial-get path, and a no-op unsubscribe.
  return {
    proveCancel: vi.fn(),
    proveSpeedUp: vi.fn(),
    pendingTxStore: {
      get: vi.fn(async () => ({ txHash: "0xOriginal" })),
      onUpdated: vi.fn(() => () => {}),
    },
  }
}

function makeService(): FakeTxLifecycleService {
  return {
    startRace: vi.fn(async () => {}),
  }
}

function makeRow({
  canShowCancel = true,
  canShowSpeedUp = false,
  submittedAt = Date.now(),
}: {
  canShowCancel?: boolean
  canShowSpeedUp?: boolean
  submittedAt?: number
} = {}) {
  return { canShowCancel, canShowSpeedUp, submittedAt }
}

/**
 * Cast the loose test stubs to the typed dep shape. The hook only calls
 * `proveCancel` / `proveSpeedUp` / `pendingTxStore` (and the latter is opaquely
 * threaded into `usePendingTx`, which we mock at module scope), so the
 * unimplemented `IPendingTxStore` surface area never runs.
 */
function asDeps(
  wallet: FakeWallet,
  service: FakeTxLifecycleService,
  row: { canShowCancel: boolean; canShowSpeedUp: boolean; submittedAt: number },
): ActivityRowRemediationDeps {
  return {
    wallet,
    txLifecycleService: service,
    row,
  } as unknown as ActivityRowRemediationDeps
}

function resetState() {
  currentOpContext = undefined
  useTxRaceReturn = {
    record: null,
    terminalState: undefined,
    transitionalSignal: undefined,
    isStillPending: false,
  }
  usePendingTxReturn = { txHash: "0xOriginal", submittedAt: Date.now() }
  mockProvingEmitter.removeAllListeners()
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe("useActivityRowRemediation (U11)", () => {
  beforeEach(() => {
    resetState()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it("scenario 1: happy path Cancel immediately calls proveCancel + startRace with kind 'cancel' and 2.5x", async () => {
    const wallet = makeWallet()
    wallet.proveCancel.mockResolvedValue({
      provenCancelTx: { tag: "proven-cancel" },
      cancelTxHash: "0xCancel",
    })
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: false })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(true)
    expect(result.current.canSpeedUp).toBe(false)
    expect(result.current.inFlight).toBe(null)

    await act(async () => {
      await result.current.requestCancel()
    })

    expect(wallet.proveCancel).toHaveBeenCalledWith("0xOriginal")
    expect(service.startRace).toHaveBeenCalledWith(
      "0xOriginal",
      "cancel",
      { tag: "proven-cancel" },
      2.5,
    )
    // After settle, inFlight returns to null.
    expect(result.current.inFlight).toBe(null)
    expect(result.current.error).toBe(null)
  })

  it("scenario 2: happy path Speed Up after 20s calls proveSpeedUp + startRace with kind 'speedup' and chosen multiplier", async () => {
    const wallet = makeWallet()
    wallet.proveSpeedUp.mockResolvedValue({
      provenSpeedUpTx: { tag: "proven-speedup" },
      speedUpTxHash: "0xSpeedUp",
    })
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(true)
    expect(result.current.canSpeedUp).toBe(true)

    await act(async () => {
      await result.current.requestSpeedUp(2)
    })

    expect(wallet.proveSpeedUp).toHaveBeenCalledWith("0xOriginal", 2)
    expect(service.startRace).toHaveBeenCalledWith(
      "0xOriginal",
      "speedup",
      { tag: "proven-speedup" },
      2,
    )
    expect(result.current.inFlight).toBe(null)
  })

  it("scenario 3: speed-up too early (canShowSpeedUp=false) — defensive guard rejects without proving", async () => {
    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: false })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    await act(async () => {
      await result.current.requestSpeedUp(2)
    })

    expect(wallet.proveSpeedUp).not.toHaveBeenCalled()
    expect(service.startRace).not.toHaveBeenCalled()
    expect(result.current.error?.message).toMatch(/wait/i)
  })

  it("scenario 4: mutual exclusion — while inFlight=cancel, requestSpeedUp is rejected", async () => {
    const wallet = makeWallet()
    let resolveCancel!: (v: unknown) => void
    wallet.proveCancel.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve
        }),
    )
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    // Kick off the cancel request — DON'T await; we want it mid-flight.
    let cancelPromise!: Promise<void>
    act(() => {
      cancelPromise = result.current.requestCancel()
    })
    await waitFor(() => expect(result.current.inFlight).toBe("cancel"))

    // Mutual-exclusion: while cancel is mid-prove, requestSpeedUp is a no-op
    // — proveSpeedUp must not be called.
    await act(async () => {
      await result.current.requestSpeedUp(2)
    })
    expect(wallet.proveSpeedUp).not.toHaveBeenCalled()

    // Resolve the cancel prove and let everything settle.
    await act(async () => {
      resolveCancel({
        provenCancelTx: { tag: "proven-cancel" },
        cancelTxHash: "0xCancel",
      })
      await cancelPromise
    })
    expect(result.current.inFlight).toBe(null)
  })

  it("scenario 5: missing record at SDK boundary surfaces 'no-pending-record' and skips startRace", async () => {
    const wallet = makeWallet()
    wallet.proveCancel.mockRejectedValue(new Error("NoPendingTxRecord"))
    const service = makeService()
    const row = makeRow({ canShowCancel: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    await act(async () => {
      await result.current.requestCancel()
    })

    expect(service.startRace).not.toHaveBeenCalled()
    expect(result.current.error?.reason).toBe("no-pending-record")
    expect(result.current.error?.message).toMatch(/too old/i)
    expect(result.current.inFlight).toBe(null)
  })

  it("scenario 6: TTL eviction — usePendingTx returns undefined → both flags false", () => {
    usePendingTxReturn = undefined
    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(false)
    expect(result.current.canSpeedUp).toBe(false)
  })

  it("scenario 7: R6 already-mined skip — proveCancel returns skipped → startRace called with undefined replacement", async () => {
    const wallet = makeWallet()
    wallet.proveCancel.mockResolvedValue({ skipped: "already-mined" })
    const service = makeService()
    const row = makeRow({ canShowCancel: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    await act(async () => {
      await result.current.requestCancel()
    })

    expect(service.startRace).toHaveBeenCalledWith(
      "0xOriginal",
      "cancel",
      undefined,
      2.5,
    )
    expect(result.current.error).toBe(null)
  })

  it("scenario 8: cold-launch — persisted race record sets inFlight to its kind", () => {
    useTxRaceReturn = {
      record: { kind: "speedup", terminalState: undefined },
      terminalState: undefined,
      transitionalSignal: undefined,
      isStillPending: false,
    }

    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.inFlight).toBe("speedup")
    // Both buttons must remain disabled while a race is in flight.
    expect(result.current.canCancel).toBe(false)
    expect(result.current.canSpeedUp).toBe(false)
  })

  it("scenario 9: cross-nonce guard 'active' state → disabledReason='another-prove-in-progress' and gates close", () => {
    currentOpContext = { state: "active", kind: "send" }

    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(false)
    expect(result.current.canSpeedUp).toBe(false)
    expect(result.current.disabledReason).toBe("another-prove-in-progress")
  })

  it("scenario 10: cross-nonce guard 'suspended' state → disabledReason='draft-held' and gates close", () => {
    currentOpContext = { state: "suspended", kind: "send" }

    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true, canShowSpeedUp: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(false)
    expect(result.current.canSpeedUp).toBe(false)
    expect(result.current.disabledReason).toBe("draft-held")
  })
})
