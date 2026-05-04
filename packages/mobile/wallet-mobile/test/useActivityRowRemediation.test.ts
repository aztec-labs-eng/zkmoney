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
  claimRaceInPrep: ReturnType<typeof vi.fn>
  releaseRaceInPrep: ReturnType<typeof vi.fn>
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
    claimRaceInPrep: vi.fn(),
    releaseRaceInPrep: vi.fn(),
  }
}

function makeRow({
  canShowCancel = true,
  canShowSpeedUp = false,
  submittedAt = Date.now(),
  synthRow,
}: {
  canShowCancel?: boolean
  canShowSpeedUp?: boolean
  submittedAt?: number
  // speedup-smoke U4 (round-3 NICE-TO-HAVE 3): optional synthRow so
  // parity tests can exercise the liveTxHash resolution branch without
  // refactoring the existing scenario callers.
  synthRow?: {
    queueId: string
    operationId?: string
    detailedStatus?: string
    txHash?: string
  }
} = {}) {
  return { canShowCancel, canShowSpeedUp, submittedAt, synthRow }
}

// speedup-smoke U4 (round-3 NICE-TO-HAVE 1): functional pending-store
// harness. Returns a wallet whose `pendingTxStore` honors a mutable
// record map and lets tests fire `onUpdated` events synchronously to
// drive the hook's MINING-window pending-record wait.
function makeWalletWithPendingStore(
  initialRecords: Record<string, { txHash: string } | undefined> = {},
) {
  const records: Record<string, { txHash: string } | undefined> = { ...initialRecords }
  const listeners = new Set<(hash: string) => void>()
  const wallet: FakeWallet = {
    proveCancel: vi.fn(),
    proveSpeedUp: vi.fn(),
    pendingTxStore: {
      get: vi.fn(async (hash: string) => records[hash.toLowerCase()]),
      onUpdated: vi.fn((cb: (hash: string) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      }),
    },
  }
  const setPendingRecord = (hash: string, rec: { txHash: string } | undefined) => {
    records[hash.toLowerCase()] = rec
  }
  const emitPendingUpdate = (hash: string) => {
    for (const cb of listeners) cb(hash)
  }
  return { wallet, setPendingRecord, emitPendingUpdate }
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

  // ─── speedup-smoke U4 — speed-up parity coverage ───────────────────────
  //
  // Round-3 review found that the existing speed-up suite covered only the
  // happy path (scenario 2). The parity work added in this branch
  // (liveTxHash from synthRow, 5s pending-record wait, corrected error copy)
  // needs explicit coverage. Per round-3 NICE-TO-HAVE: per-test fake
  // timers (NOT suite-wide) so the `act`/`waitFor` tests above don't break.
  describe("speed-up parity (U4)", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it("U4a: requestSpeedUp uses synthRow.txHash as liveTxHash when present", async () => {
      const { wallet, setPendingRecord } = makeWalletWithPendingStore()
      setPendingRecord("0xLive", { txHash: "0xLive" })
      wallet.proveSpeedUp.mockResolvedValue({
        provenSpeedUpTx: { tag: "proven-speedup" },
        speedUpTxHash: "0xSpeedUp",
      })
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xLive" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestSpeedUp(2)
      })

      // Hook must use the patched live hash, not originalTxHash.
      expect(wallet.proveSpeedUp).toHaveBeenCalledWith("0xLive", 2)
      expect(service.startRace).toHaveBeenCalledWith(
        "0xLive",
        "speedup",
        { tag: "proven-speedup" },
        2,
      )
    })

    it("U4a: requestSpeedUp bails when synthRow.txHash equals queueId (not yet patched)", async () => {
      const { wallet } = makeWalletWithPendingStore()
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "q-1" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestSpeedUp(2)
      })

      expect(wallet.proveSpeedUp).not.toHaveBeenCalled()
      expect(service.startRace).not.toHaveBeenCalled()
      expect(result.current.error?.reason).toBe("no-pending-record")
      expect(result.current.error?.message).toMatch(/not yet on-chain/i)
    })

    it("U4b: pending wait resolves via onUpdated when record lands after subscribe", async () => {
      const { wallet, setPendingRecord, emitPendingUpdate } = makeWalletWithPendingStore()
      // Record absent on first get; lands shortly after subscribe.
      wallet.proveSpeedUp.mockResolvedValue({
        provenSpeedUpTx: { tag: "proven-speedup" },
        speedUpTxHash: "0xSpeedUp",
      })
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      let speedupPromise!: Promise<void>
      act(() => {
        speedupPromise = result.current.requestSpeedUp(2)
      })

      // Drive the pending-record landing event after the subscription is wired.
      await act(async () => {
        setPendingRecord("0xOriginal", { txHash: "0xOriginal" })
        emitPendingUpdate("0xOriginal")
        await speedupPromise
      })

      expect(wallet.proveSpeedUp).toHaveBeenCalledWith("0xOriginal", 2)
      // Round-impl-review NICE-TO-HAVE 1: assert the full startRace args
      // here, not just "called" — guards against a regression where prove
      // uses `liveTxHash` but race tracking uses the wrong hash.
      expect(service.startRace).toHaveBeenCalledWith(
        "0xOriginal",
        "speedup",
        { tag: "proven-speedup" },
        2,
      )
      expect(result.current.error).toBe(null)
    })

    it("U4b: pending wait surfaces no-pending-record on 5s timeout", async () => {
      const { wallet } = makeWalletWithPendingStore()
      // Never land a record — only the timer can resolve the wait.
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      let speedupPromise!: Promise<void>
      act(() => {
        speedupPromise = result.current.requestSpeedUp(2)
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
        await speedupPromise
      })

      expect(wallet.proveSpeedUp).not.toHaveBeenCalled()
      expect(service.startRace).not.toHaveBeenCalled()
      expect(result.current.error?.reason).toBe("no-pending-record")
      expect(result.current.error?.message).toMatch(/not yet confirmed/i)
    })

    it("U4c: NoPendingTxRecord at SDK boundary surfaces 'too old to speed up' (not 'cancel')", async () => {
      const { wallet, setPendingRecord } = makeWalletWithPendingStore()
      setPendingRecord("0xOriginal", { txHash: "0xOriginal" })
      wallet.proveSpeedUp.mockRejectedValue(new Error("NoPendingTxRecord"))
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestSpeedUp(2)
      })

      expect(service.startRace).not.toHaveBeenCalled()
      expect(result.current.error?.reason).toBe("no-pending-record")
      expect(result.current.error?.message).toMatch(/speed up/i)
      expect(result.current.error?.message).not.toMatch(/cancel/i)
    })

    it("U4d: already-mined skip — proveSpeedUp returns skipped → startRace called with undefined replacement and chosen multiplier", async () => {
      const { wallet, setPendingRecord } = makeWalletWithPendingStore()
      setPendingRecord("0xOriginal", { txHash: "0xOriginal" })
      wallet.proveSpeedUp.mockResolvedValue({ skipped: "already-mined" })
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestSpeedUp(3)
      })

      expect(service.startRace).toHaveBeenCalledWith(
        "0xOriginal",
        "speedup",
        undefined,
        3,
      )
      expect(result.current.error).toBe(null)
    })
  })

  // ─── Race-in-prep claim/release contract (round-impl-review SHOULD-FIX 3) ──
  //
  // The SUCCESS-flicker fix relies on requestCancel / requestSpeedUp claiming
  // the race-in-prep slot BEFORE the prove starts and releasing it on every
  // exit path (success via finally, prove-throw, post-claim no-pending bail).
  // These tests pin the claim/release contract directly.
  describe("race-in-prep claim/release contract", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it("requestCancel: claims before prove and releases on success", async () => {
      const { wallet, setPendingRecord } = makeWalletWithPendingStore()
      setPendingRecord("0xOriginal", { txHash: "0xOriginal" })
      wallet.proveCancel.mockResolvedValue({
        provenCancelTx: { tag: "proven-cancel" },
        cancelTxHash: "0xCancel",
      })
      const service = makeService()
      const row = makeRow({ canShowCancel: true, synthRow: { queueId: "q-1", txHash: "0xOriginal" } })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestCancel()
      })

      // claim once before prove, release once in finally — the persisted
      // race record then takes over for any subsequent SUCCESS writers.
      expect(service.claimRaceInPrep).toHaveBeenCalledTimes(1)
      expect(service.claimRaceInPrep).toHaveBeenCalledWith("0xOriginal")
      expect(service.releaseRaceInPrep).toHaveBeenCalledTimes(1)
      expect(service.releaseRaceInPrep).toHaveBeenCalledWith("0xOriginal")
    })

    it("requestSpeedUp: releases on prove throw (no leaked claim)", async () => {
      const { wallet, setPendingRecord } = makeWalletWithPendingStore()
      setPendingRecord("0xOriginal", { txHash: "0xOriginal" })
      wallet.proveSpeedUp.mockRejectedValue(new Error("boom"))
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestSpeedUp(2)
      })

      expect(service.claimRaceInPrep).toHaveBeenCalledTimes(1)
      expect(service.releaseRaceInPrep).toHaveBeenCalledTimes(1)
      expect(service.startRace).not.toHaveBeenCalled()
    })

    it("requestSpeedUp: releases on 5s pending-record timeout (no leaked claim)", async () => {
      const { wallet } = makeWalletWithPendingStore()
      // Never land a record — only the 5s timer can resolve the wait.
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        canShowSpeedUp: true,
        synthRow: { queueId: "q-1", txHash: "0xOriginal" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      let p!: Promise<void>
      act(() => {
        p = result.current.requestSpeedUp(2)
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
        await p
      })

      expect(service.claimRaceInPrep).toHaveBeenCalledTimes(1)
      expect(service.releaseRaceInPrep).toHaveBeenCalledTimes(1)
      expect(wallet.proveSpeedUp).not.toHaveBeenCalled()
    })

    it("requestCancel: queueId-only liveTxHash bails BEFORE claiming (no leaked claim under queueId key)", async () => {
      // Round-impl-review SHOULD-FIX 1: claim is below the
      // `liveTxHash === queueId` bail so a queue-id-only key never gets
      // stranded in the in-prep set.
      const { wallet } = makeWalletWithPendingStore()
      const service = makeService()
      const row = makeRow({
        canShowCancel: true,
        synthRow: { queueId: "q-1", txHash: "q-1" },
      })

      const { result } = renderHook(() =>
        useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
      )

      await act(async () => {
        await result.current.requestCancel()
      })

      expect(service.claimRaceInPrep).not.toHaveBeenCalled()
      expect(service.releaseRaceInPrep).not.toHaveBeenCalled()
      expect(wallet.proveCancel).not.toHaveBeenCalled()
    })
  })
})
