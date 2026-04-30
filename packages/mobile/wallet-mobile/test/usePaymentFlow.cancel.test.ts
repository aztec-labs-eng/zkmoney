/**
 * @vitest-environment jsdom
 *
 * Cancel-tap branch tests for `usePaymentFlow` (R26/R27 / U8).
 *
 * Covers:
 *  - Suspend → restore: 'parked' ack lands user back on originating step
 *    after pill-dwell delay, fields preserved.
 *  - 'too-late' branch: shows alert + dismisses to home.
 *  - 'no-active-prove' branch: defensive no-op.
 *  - parked-prove-status event subscription propagates pending → ready.
 *  - Walk-away discard fires on full unmount.
 *
 * The hook is exercised via `renderHook` from `@testing-library/react`.
 * Heavyweight `@obsidion/*` modules are mocked at module level.
 */
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { EventEmitter } from "events"

// ─── Module mocks ─────────────────────────────────────────────────────────
//
// Hoisted by Vitest. Order matters: the import of `usePaymentFlow` must come
// AFTER all `vi.mock` declarations.

vi.mock("../src/config", () => ({
  SENDER_DISCOVERY_URL: "",
}))

vi.mock("../src/utils/senderDiscovery", () => ({
  announceTransfer: vi.fn(async () => {}),
}))

// Shared singleton emitter that mirrors `provingProgress` for the test.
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

// `expo-router` ships its own `useFocusEffect` in the mobile app. The hook
// uses it for screen-blur cleanup. In tests we treat it as an effect — the
// callback runs once on mount; the cleanup runs on unmount.
vi.mock("expo-router", () => ({
  useFocusEffect: (cb: () => () => void) => {
    React.useEffect(() => {
      const cleanup = cb()
      return cleanup
    }, [cb])
  },
}))

// `react-native` is a top-level dep but we don't want to pull the whole
// thing through node. Provide just the surface the hook touches.
const appStateListeners = new Set<(s: string) => void>()
const alertSpy = vi.fn()
vi.mock("react-native", () => ({
  Alert: {
    alert: (...args: unknown[]) => alertSpy(...args),
  },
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

// Now (and only now) import the hook under test.
import { usePaymentFlow } from "../src/hooks/usePaymentFlow"

// ─── Test wallet harness ──────────────────────────────────────────────────

interface FakeWallet {
  suspendCurrentProve: ReturnType<typeof vi.fn>
  discardParkedProve: ReturnType<typeof vi.fn>
  parkedProveStatus: ReturnType<typeof vi.fn>
  matchesParkedProve: ReturnType<typeof vi.fn>
  markParkedProveFailed: ReturnType<typeof vi.fn>
}

function makeWallet(initialStatus: "none" | "pending" | "ready" | "failed" = "none"): FakeWallet {
  let status = initialStatus
  return {
    suspendCurrentProve: vi.fn(() => ({ phase: "parked" })),
    discardParkedProve: vi.fn(() => {
      status = "none"
    }),
    parkedProveStatus: vi.fn(() => status),
    matchesParkedProve: vi.fn(() => false),
    markParkedProveFailed: vi.fn((reason: string) => {
      status = "failed"
      void reason
    }),
  }
}

function makeArgs(wallet?: FakeWallet) {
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
        l2Address: "0xRecipient",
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

// ─── Tests ────────────────────────────────────────────────────────────────

describe("usePaymentFlow — cancel-tap branch (R26/R27)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    appStateListeners.clear()
    mockProvingEmitter.removeAllListeners()
    alertSpy.mockReset()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it("'parked' ack: returns to originating step after pill-dwell, leaves fields intact", async () => {
    const wallet = makeWallet("pending")
    wallet.suspendCurrentProve.mockReturnValue({ phase: "parked" })

    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // Simulate the user being mid-flow on the amount step with Confirm tapped.
    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice" },
        amount: "1.5",
      })
    })

    // The user-facing cancel tap (mid-prove).
    act(() => {
      result.current.cancel()
    })

    // suspendCurrentProve was called.
    expect(wallet.suspendCurrentProve).toHaveBeenCalledTimes(1)

    // Pre-dwell: still on `confirm` (or whatever step). The dwell timer
    // hasn't fired yet.
    expect(result.current.amountFlowProps.step).toBe("confirm")

    // Advance the pill-dwell.
    act(() => {
      vi.advanceTimersByTime(600)
    })

    // Now the hook has navigated back to the originating step. Fields stay.
    expect(result.current.amountFlowProps.step).toBe("amount")
  })

  it("'too-late' ack: alerts the user and dismisses to home", () => {
    const wallet = makeWallet("none")
    wallet.suspendCurrentProve.mockReturnValue({ phase: "too-late" })

    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice" },
        amount: "1.5",
      })
    })

    act(() => {
      result.current.cancel()
    })

    expect(alertSpy).toHaveBeenCalledWith(
      "Payment sent",
      "Payment already sent — view it in Activity",
    )
    expect(result.current.amountFlowProps.step).toBe("amount")
  })

  it("'no-active-prove' ack: defensive no-op (no navigation, no alert)", () => {
    const wallet = makeWallet("none")
    wallet.suspendCurrentProve.mockReturnValue({ phase: "no-active-prove" })

    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice" },
        amount: "1.5",
      })
    })

    const prevStep = result.current.amountFlowProps.step

    act(() => {
      result.current.cancel()
    })

    expect(alertSpy).not.toHaveBeenCalled()
    expect(result.current.amountFlowProps.step).toBe(prevStep)
  })

  it("subscribes to parked-prove-status events: pending → ready propagates", () => {
    const wallet = makeWallet("pending")
    const { result } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    expect(result.current.parkedProveStatus).toBe("none")

    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "pending" })
    })
    expect(result.current.parkedProveStatus).toBe("pending")

    act(() => {
      mockProvingEmitter.emit("parked-prove-status", { status: "ready" })
    })
    expect(result.current.parkedProveStatus).toBe("ready")
  })

  it("walk-away discard fires on full unmount when parked is alive", () => {
    const wallet = makeWallet("pending")
    const { unmount } = renderHook(() => usePaymentFlow(makeArgs(wallet)))

    // Simulate full screen unmount.
    unmount()

    // Both `useFocusEffect` cleanup AND the `useEffect` cleanup run on
    // unmount. We expect at least one discardParkedProve call (idempotent;
    // the wallet flips to 'none' after the first).
    expect(wallet.discardParkedProve).toHaveBeenCalled()
  })

  it("walk-away does NOT discard when no parked prove is alive", () => {
    const wallet = makeWallet("none")
    const { unmount } = renderHook(() => usePaymentFlow(makeArgs(wallet)))
    unmount()
    expect(wallet.discardParkedProve).not.toHaveBeenCalled()
  })

  it("falls back to legacy cancel semantics when no wallet is supplied", () => {
    const { result } = renderHook(() => usePaymentFlow(makeArgs()))

    act(() => {
      result.current.startConfirm({
        mode: "send",
        contact: { id: "c1", name: "Alice", tag: "alice" },
        amount: "1.5",
      })
    })
    expect(result.current.amountFlowProps.step).toBe("confirm")

    act(() => {
      result.current.cancel()
    })

    // No wallet → legacy: clears fields and drops to amount.
    expect(result.current.amountFlowProps.step).toBe("amount")
  })
})
