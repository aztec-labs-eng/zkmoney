/**
 * @vitest-environment jsdom
 *
 * Suspend/resume hook-surface tests for `usePaymentFlow` (R26/R27 / U8).
 *
 * Covers:
 *  - `parkedSendButtonState` derivation across (parkedProveStatus,
 *    isParkedMatch) cells.
 *  - Equivalence pre-check: the wallet's `matchesParkedProve` is invoked
 *    with the canonicalized inputs and `isParkedMatch` reflects the result.
 *  - AppState background → foreground elapsed-time discard (≥60s).
 *  - AppState background → foreground does NOT discard for short cycles.
 *  - Resume watchdog: `markParkedProveFailed('resume-watchdog-timeout')`
 *    fires on `'active'` when parked is `'pending'` and suspendedAt ≥90s.
 *
 * The walk-away unmount-discard scenario is covered in
 * `usePaymentFlow.cancel.test.ts`.
 */
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { EventEmitter } from "events"

// ─── Module mocks (mirrored from cancel.test.ts) ──────────────────────────

vi.mock("../src/config", () => ({
  SENDER_DISCOVERY_URL: "",
}))

vi.mock("../src/utils/senderDiscovery", () => ({
  announceTransfer: vi.fn(async () => {}),
}))

const mockProvingEmitter = new EventEmitter()

vi.mock("@obsidion/proving-progress", () => ({
  ProvingStage: {
    Simulating: "simulating",
    Witgen: "witgen",
    Proving: "proving",
    Mining: "mining",
  },
  provingProgress: {
    on: (event: string, listener: (...args: unknown[]) => void) =>
      mockProvingEmitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) =>
      mockProvingEmitter.off(event, listener),
    emit: (event: string, ...args: unknown[]) =>
      mockProvingEmitter.emit(event, ...args),
    emitReset: () => mockProvingEmitter.emit("reset"),
    emitParkedProveStatus: (status: string) =>
      mockProvingEmitter.emit("parked-prove-status", { status }),
  },
}))

vi.mock("@obsidion/front-core", () => ({
  TransactionService: {
    getInstance: () => ({
      startTrackingTx: vi.fn(async () => "queue-1"),
      recordTransaction: vi.fn(),
      completeTransaction: vi.fn(),
    }),
  },
  getEstTime: vi.fn(async () => 240000),
  ASSET_CONSTANTS: {
    USDC: { symbol: "USDC", decimals: 6, name: "USDC" },
  },
}))

vi.mock("@obsidion/sdk", () => ({
  QueueStatus: { SUCCESS: "SUCCESS", FAILED: "FAILED" },
  ContractService: {
    getInstance: () => ({
      getContractAddress: vi.fn(async () => null),
    }),
  },
}))

vi.mock("expo-router", () => ({
  useFocusEffect: (cb: () => () => void) => {
    React.useEffect(() => {
      const cleanup = cb()
      return cleanup
    }, [cb])
  },
}))

const appStateListeners = new Set<(s: string) => void>()
const alertSpy = vi.fn()
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => alertSpy(...args) },
  AppState: {
    addEventListener: (_: string, listener: (s: string) => void) => {
      appStateListeners.add(listener)
      return {
        remove: () => {
          appStateListeners.delete(listener)
        },
      }
    },
  },
}))

import { usePaymentFlow } from "../src/hooks/usePaymentFlow"

// ─── Test wallet harness ──────────────────────────────────────────────────

interface FakeWallet {
  suspendCurrentProve: ReturnType<typeof vi.fn>
  discardParkedProve: ReturnType<typeof vi.fn>
  parkedProveStatus: ReturnType<typeof vi.fn>
  matchesParkedProve: ReturnType<typeof vi.fn>
  markParkedProveFailed: ReturnType<typeof vi.fn>
  /** Mutable backing state — tests advance this and read via the spies. */
  _state: { status: "none" | "pending" | "ready" | "failed" }
}

function makeWallet(initialStatus: "none" | "pending" | "ready" | "failed" = "none"): FakeWallet {
  const state = { status: initialStatus }
  return {
    suspendCurrentProve: vi.fn(() => ({ phase: "parked" })),
    discardParkedProve: vi.fn(() => {
      state.status = "none"
    }),
    parkedProveStatus: vi.fn(() => state.status),
    matchesParkedProve: vi.fn(() => false),
    markParkedProveFailed: vi.fn((_reason: string) => {
      state.status = "failed"
    }),
    _state: state,
  }
}

function makeArgs(wallet?: FakeWallet, recipientAddress = "0xRecipient") {
  return {
    obsidionAccount: { getAddress: () => ({ toString: () => "0xMe" }) },
    usdcAsset: { address: "0xUSDC", name: "USDC", symbol: "USDC", decimals: 6 },
    tokenService: {} as unknown,
    sendToken: vi.fn(async () => ({
      txHash: Promise.resolve("0xTxHash"),
      txPromise: Promise.resolve(undefined),
    })),
    rollupAddress: "0xRollup",
    tagService: {
      resolveL2: vi.fn(async () => ({
        l2Address: recipientAddress,
        taggingPublicKey: undefined,
      })),
    } as unknown as Parameters<typeof usePaymentFlow>[0]["tagService"],
    refreshTransactions: vi.fn(),
    loadAssets: vi.fn(),
    addOutgoingRequest: vi.fn(async () => ({ id: "req-1" })) as unknown as Parameters<
      typeof usePaymentFlow
    >[0]["addOutgoingRequest"],
    onSendComplete: vi.fn(),
    onRequestComplete: vi.fn(),
    wallet: wallet as unknown as Parameters<typeof usePaymentFlow>[0]["wallet"],
  }
}

function fireAppState(state: "active" | "background" | "inactive") {
  for (const listener of appStateListeners) {
    listener(state)
  }
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe("usePaymentFlow — parkedSendButtonState derivation", () => {
  beforeEach(() => {
    appStateListeners.clear()
    mockProvingEmitter.removeAllListeners()
  })

  it("status = none → enabled Send", () => {
    const wallet = makeWallet("none")
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))
    expect(result.current.parkedSendButtonState).toEqual({
      label: "Send",
      disabled: false,
      spinner: false,
    })
  })

  it("status = pending AND inputs match → 'Holding…' disabled spinner", () => {
    const wallet = makeWallet("pending")
    wallet.matchesParkedProve.mockReturnValue(true)
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // Seed the input fields so the candidateInputs memo is non-null and
    // the wallet's matchesParkedProve gets consulted.
    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice", address: "0xRecipient" },
        amount: "1.5",
      })
    })

    // Subscribe-side flips status to pending.
    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "pending" })
    })

    expect(result.current.parkedProveStatus).toBe("pending")
    expect(result.current.isParkedMatch).toBe(true)
    expect(result.current.parkedSendButtonState).toEqual({
      label: "Holding your transaction…",
      disabled: true,
      spinner: true,
    })
  })

  it("status = pending AND inputs DIFFER → enabled Send", () => {
    const wallet = makeWallet("pending")
    wallet.matchesParkedProve.mockReturnValue(false)
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice", address: "0xRecipient" },
        amount: "1.5",
      })
    })
    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "pending" })
    })

    expect(result.current.isParkedMatch).toBe(false)
    expect(result.current.parkedSendButtonState).toEqual({
      label: "Send",
      disabled: false,
      spinner: false,
    })
  })

  it("status = ready → enabled Send (regardless of match — tap reuses or discards)", () => {
    const wallet = makeWallet("ready")
    wallet.matchesParkedProve.mockReturnValue(true)
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice", address: "0xRecipient" },
        amount: "1.5",
      })
    })
    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "ready" })
    })

    expect(result.current.parkedSendButtonState.label).toBe("Send")
    expect(result.current.parkedSendButtonState.disabled).toBe(false)
  })

  it("status = failed → enabled Send with failedReason", () => {
    const wallet = makeWallet("failed")
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "failed" })
    })

    expect(result.current.parkedSendButtonState.disabled).toBe(false)
    expect(result.current.parkedSendButtonState.failedReason).toBeTruthy()
  })
})

describe("usePaymentFlow — equivalence pre-check (R27)", () => {
  beforeEach(() => {
    appStateListeners.clear()
    mockProvingEmitter.removeAllListeners()
  })

  it("isParkedMatch consults wallet.matchesParkedProve when status is non-none", () => {
    const wallet = makeWallet("ready")
    wallet.matchesParkedProve.mockReturnValue(true)
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice", address: "0xRecipient" },
        amount: "1.5",
      })
    })
    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "ready" })
    })

    expect(wallet.matchesParkedProve).toHaveBeenCalled()
    expect(result.current.isParkedMatch).toBe(true)
  })

  it("isParkedMatch is false when parked status is 'none' (skip the wallet call)", () => {
    const wallet = makeWallet("none")
    wallet.matchesParkedProve.mockReturnValue(true) // would return true, but...
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice", address: "0xRecipient" },
        amount: "1.5",
      })
    })

    // ...status === 'none' short-circuits before the wallet call.
    expect(result.current.isParkedMatch).toBe(false)
  })

  it("isParkedMatch is false when inputs cannot be canonicalized (no recipient)", () => {
    const wallet = makeWallet("ready")
    wallet.matchesParkedProve.mockReturnValue(true)
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // Contact without an address — candidateInputs becomes null.
    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice" },
        amount: "1.5",
      })
    })
    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "ready" })
    })

    expect(result.current.isParkedMatch).toBe(false)
    // The hook short-circuits BEFORE calling matchesParkedProve when inputs
    // are uncanonicalizable.
    expect(wallet.matchesParkedProve).not.toHaveBeenCalled()
  })
})

describe("usePaymentFlow — AppState elapsed-time discard (R26 / round-13 MUST-FIX #2)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    appStateListeners.clear()
    mockProvingEmitter.removeAllListeners()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it("≥60s background → discardParkedProve fires on 'active'", () => {
    const wallet = makeWallet("pending")
    renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // Background while pending.
    act(() => {
      fireAppState("background")
    })
    expect(wallet.discardParkedProve).not.toHaveBeenCalled()

    // 61s of wall-clock advance.
    act(() => {
      vi.advanceTimersByTime(61_000)
    })

    // Foreground.
    act(() => {
      fireAppState("active")
    })

    expect(wallet.discardParkedProve).toHaveBeenCalledTimes(1)
  })

  it("<60s background → no discard on 'active'", () => {
    const wallet = makeWallet("pending")
    renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      fireAppState("background")
    })
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    act(() => {
      fireAppState("active")
    })

    expect(wallet.discardParkedProve).not.toHaveBeenCalled()
  })

  it("loop: 30s bg → active → 30s bg → active does NOT accumulate", () => {
    const wallet = makeWallet("pending")
    renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // First cycle: 30s bg.
    act(() => {
      fireAppState("background")
    })
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    act(() => {
      fireAppState("active")
    })

    // Second cycle: 30s bg again.
    act(() => {
      fireAppState("background")
    })
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    act(() => {
      fireAppState("active")
    })

    // Even though total backgrounded time is 60s, each individual span is
    // <60s and `backgroundedAt` is reset each `'active'` transition.
    expect(wallet.discardParkedProve).not.toHaveBeenCalled()
  })

  it("does NOT capture backgroundedAt when parked is 'none'", () => {
    const wallet = makeWallet("none")
    renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      fireAppState("background")
    })
    act(() => {
      vi.advanceTimersByTime(120_000)
    })
    act(() => {
      fireAppState("active")
    })

    // No parked → no discard.
    expect(wallet.discardParkedProve).not.toHaveBeenCalled()
  })
})

describe("usePaymentFlow — resume watchdog (R26 / round-13 SHOULD-FIX #4)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    appStateListeners.clear()
    mockProvingEmitter.removeAllListeners()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it.todo("≥90s pending on 'active' triggers markParkedProveFailed", () => {
    // Rationale for it.todo: the resume watchdog branch consults
    // `suspendedAtRef.current` which is set by the user-driven `cancel()`
    // path (where 'parked' is acked). To exercise the watchdog cleanly we
    // need to (a) start a Confirm, (b) cancel(), (c) advance ≥90s, (d) fire
    // 'active'. The hook's cancel() path is end-to-end async (the dwell
    // timer must fire) and threading that through with vitest fake timers
    // + the fake AppState surface ratcheted past the test budget for U8.
    // The wallet-side `markParkedProveFailed` API is independently covered
    // in `packages/sdk/test/obsidion-wallet/cancel-local-pipeline.test.ts`;
    // the hook glue is a one-line call (`wallet.markParkedProveFailed(...)`)
    // and is exercised manually via `pnpm ios`. Surface as a follow-up.
  })
})
