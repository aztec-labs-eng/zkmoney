/**
 * @vitest-environment jsdom
 *
 * Tests for `useActivityRowRemediation`.
 *
 * Numbering follows the plan's scenario list, so it is not contiguous:
 *  1.  Happy path Cancel immediately.
 *  5.  Missing record at SDK boundary (`NoPendingTxRecord`).
 *  6.  TTL eviction.
 *  7.  Already-mined skip.
 *  8.  Cold-launch with persisted race record (live / terminal).
 *  9.  Cross-nonce guard `'another-prove-in-progress'`.
 *
 * Mocks `@obsidion/proving-progress` and `@obsidion/front-core` so the hook
 * runs against synthetic event emitters and stub return values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { EventEmitter } from "events"

// ─── Module mocks ─────────────────────────────────────────────────────────

const mockProvingEmitter = new EventEmitter()
let currentOpContext: { kind: string } | undefined = undefined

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
  record: {
    terminalState: string | undefined
    status?: "submitting" | "racing" | "terminal"
    replacementTxHash?: string
  } | null
  terminalState: string | undefined
  errorReason: string | undefined
  transitionalSignal: string | undefined
  isStillPending: boolean
} = {
  record: null,
  terminalState: undefined,
  errorReason: undefined,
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
  submittedAt = Date.now(),
  synthRow,
}: {
  canShowCancel?: boolean
  submittedAt?: number
  synthRow?: {
    queueId: string
    operationId?: string
    detailedStatus?: string
    txHash?: string
  }
} = {}) {
  return { canShowCancel, submittedAt, synthRow }
}

// Functional pending-store harness. Returns a wallet whose `pendingTxStore`
// honors a mutable record map and lets tests fire `onUpdated` events
// synchronously to drive the hook's MINING-window pending-record wait.
function makeWalletWithPendingStore(
  initialRecords: Record<string, { txHash: string } | undefined> = {},
) {
  const records: Record<string, { txHash: string } | undefined> = { ...initialRecords }
  const listeners = new Set<(hash: string) => void>()
  const wallet: FakeWallet = {
    proveCancel: vi.fn(),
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
 * `proveCancel` / `pendingTxStore` (and the latter is opaquely threaded
 * into `usePendingTx`, which we mock at module scope), so the
 * unimplemented `IPendingTxStore` surface area never runs.
 */
function asDeps(
  wallet: FakeWallet,
  service: FakeTxLifecycleService,
  row: { canShowCancel: boolean; submittedAt: number },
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
    errorReason: undefined,
    transitionalSignal: undefined,
    isStillPending: false,
  }
  usePendingTxReturn = { txHash: "0xOriginal", submittedAt: Date.now() }
  mockProvingEmitter.removeAllListeners()
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe("useActivityRowRemediation", () => {
  beforeEach(() => {
    resetState()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it("scenario 1: happy path Cancel immediately calls proveCancel + startRace with 2.5x", async () => {
    const wallet = makeWallet()
    wallet.proveCancel.mockResolvedValue({
      provenCancelTx: { tag: "proven-cancel" },
      cancelTxHash: "0xCancel",
    })
    const service = makeService()
    const row = makeRow({ canShowCancel: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(true)
    expect(result.current.inFlight).toBe(null)

    await act(async () => {
      await result.current.requestCancel()
    })

    expect(wallet.proveCancel).toHaveBeenCalledWith("0xOriginal")
    expect(service.startRace).toHaveBeenCalledWith(
      "0xOriginal",
      { tag: "proven-cancel" },
      2.5,
    )
    // After settle, inFlight returns to null.
    expect(result.current.inFlight).toBe(null)
    expect(result.current.error).toBe(null)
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

  it("scenario 6: TTL eviction — usePendingTx returns undefined → canCancel false", () => {
    usePendingTxReturn = undefined
    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(false)
  })

  it("scenario 7: already-mined skip — proveCancel returns skipped → startRace called with undefined replacement", async () => {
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
      undefined,
      2.5,
    )
    expect(result.current.error).toBe(null)
  })

  it("scenario 8a: cold-launch with a live persisted race record drives the DTO and closes the gate", () => {
    useTxRaceReturn = {
      record: {
        terminalState: undefined,
        status: "racing",
        replacementTxHash: "0xReplacement",
      },
      terminalState: undefined,
      errorReason: undefined,
      transitionalSignal: "original-reverted",
      isStillPending: true,
    }

    const { result } = renderHook(() =>
      useActivityRowRemediation(
        "0xOriginal",
        asDeps(makeWallet(), makeService(), makeRow({ canShowCancel: true })),
      ),
    )

    expect(result.current.inFlight).toBe("cancel")
    expect(result.current.provingPhase).toBe("racing")
    expect(result.current.replacementTxHash).toBe("0xReplacement")
    expect(result.current.transitionalSignal).toBe("original-reverted")
    expect(result.current.isStillPending).toBe(true)
    expect(result.current.terminalLeg).toBe("cancel")
    // A race already running is its own ineligibility reason, distinct from
    // the cross-nonce guard — no `disabledReason` accompanies it.
    expect(result.current.canCancel).toBe(false)
    expect(result.current.disabledReason).toBe(null)
  })

  it("scenario 8b: cold-launch with a terminal persisted race record surfaces the terminal fields", () => {
    useTxRaceReturn = {
      record: {
        terminalState: "mined-as-replacement",
        status: "racing",
        replacementTxHash: "0xReplacement",
      },
      terminalState: "mined-as-replacement",
      errorReason: "submit-rejected-other",
      transitionalSignal: undefined,
      isStillPending: false,
    }

    const { result } = renderHook(() =>
      useActivityRowRemediation(
        "0xOriginal",
        asDeps(makeWallet(), makeService(), makeRow({ canShowCancel: true })),
      ),
    )

    // `inFlight` drops at terminalization but `terminalLeg` survives it, so
    // post-terminal copy still reads "cancel".
    expect(result.current.inFlight).toBe(null)
    expect(result.current.provingPhase).toBe(undefined)
    expect(result.current.terminalLeg).toBe("cancel")
    expect(result.current.terminalState).toBe("mined-as-replacement")
    expect(result.current.errorReason).toBe("submit-rejected-other")
    expect(result.current.canCancel).toBe(false)
  })

  it("scenario 9: cross-nonce guard → disabledReason='another-prove-in-progress' and gate closes", () => {
    currentOpContext = { kind: "send" }

    const wallet = makeWallet()
    const service = makeService()
    const row = makeRow({ canShowCancel: true })

    const { result } = renderHook(() =>
      useActivityRowRemediation("0xOriginal", asDeps(wallet, service, row)),
    )

    expect(result.current.canCancel).toBe(false)
    expect(result.current.disabledReason).toBe("another-prove-in-progress")
  })

  // ─── Race-in-prep claim/release contract ──
  //
  // The SUCCESS-flicker fix relies on requestCancel claiming the race-in-prep
  // slot BEFORE the prove starts and releasing it on every exit path
  // (success via finally, prove-throw, post-claim no-pending bail).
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

    it("requestCancel: queueId-only liveTxHash bails BEFORE claiming (no leaked claim under queueId key)", async () => {
      // Claim is below the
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
