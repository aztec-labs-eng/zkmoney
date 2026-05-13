// @vitest-environment jsdom
/**
 * useInFlowCancel — covers the 4-branch state machine
 * (aborted-local / too-late / no-active-prove / suspended-no-op), the
 * synchronous-before-async ordering invariant, the double-tap latch + reset,
 * the writeback-failure auto-reset of the latch, `retryWriteback`'s
 * success/failure paths, and the U1 auto-drain subscription (drainPendingRef
 * + onAbortDrained + flushAbortDrainedIfPending).
 *
 * Mocks `TxLifecycleService.getInstance().cancelPreSubmitByQueueId`,
 * `provingProgress.emitTerminalState`, and the EventEmitter surface of
 * `provingProgress` (`on`/`off`/`getCurrentOperationContext`) so the hook's
 * state machine + drain subscription can be exercised in isolation under
 * jsdom. The mock's emit helper invokes listeners SYNCHRONOUSLY within the
 * same tick — several call-order tests depend on this.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

// ---- Mocks ---------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const cancelPreSubmitByQueueId = vi.fn(() => Promise.resolve())
  const emitTerminalState = vi.fn()
  // Tiny in-memory event-emitter stub for `provingProgress.on/off`. emit is
  // a plain helper (not a mocked method) — tests call `mocks.emit(...)`
  // directly to drive the hook's subscription handler.
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const on = vi.fn((event: string, fn: (payload: unknown) => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(fn)
  })
  const off = vi.fn((event: string, fn: (payload: unknown) => void) => {
    listeners.get(event)?.delete(fn)
  })
  const emit = (event: string, payload: unknown) => {
    listeners.get(event)?.forEach((fn) => fn(payload))
  }
  // The hook reads `getCurrentOperationContext()` inside cancel() to detect
  // the immediate-clear race. Default to a truthy stub so most tests see
  // "context is registered, prove in flight" semantics; tests that want to
  // exercise the sync-flush race set it to undefined via setCurrentContext.
  let currentContext: unknown = { stub: "active-context" }
  const getCurrentOperationContext = vi.fn(() => currentContext)
  const setCurrentContext = (ctx: unknown) => {
    currentContext = ctx
  }
  return {
    cancelPreSubmitByQueueId,
    emitTerminalState,
    on,
    off,
    emit,
    getCurrentOperationContext,
    setCurrentContext,
    listeners,
  }
})

vi.mock("@obsidion/front-core", () => ({
  TxLifecycleService: {
    getInstance: () => ({
      cancelPreSubmitByQueueId: mocks.cancelPreSubmitByQueueId,
    }),
  },
}))

vi.mock("@obsidion/proving-progress", () => ({
  provingProgress: {
    emitTerminalState: mocks.emitTerminalState,
    on: mocks.on,
    off: mocks.off,
    getCurrentOperationContext: mocks.getCurrentOperationContext,
  },
}))

// ---- Subject ------------------------------------------------------------

import {
  useInFlowCancel,
  type InFlightCancelIds,
  type UseInFlowCancelInputs,
} from "../../src/hooks/useInFlowCancel"

// ---- Test fixtures ------------------------------------------------------

type Phase = "aborted-local" | "too-late" | "no-active-prove" | "suspended-no-op"

interface Harness {
  wallet: { requestLocalCancel: ReturnType<typeof vi.fn> }
  ids: { current: InFlightCancelIds | null }
  callbacks: {
    onCleaningUp: ReturnType<typeof vi.fn>
    onTooLate: ReturnType<typeof vi.fn>
    onWritebackFailed: ReturnType<typeof vi.fn>
    onWritebackSucceeded: ReturnType<typeof vi.fn>
    onAbortDrained: ReturnType<typeof vi.fn>
    onWalletMissing: ReturnType<typeof vi.fn>
  }
  setPhase: (phase: Phase) => void
}

function makeHarness(initialIds: InFlightCancelIds | null = {
  queueId: "q-abc",
  operationId: "send_op_1",
}): Harness {
  let nextPhase: Phase = "aborted-local"
  const wallet = {
    requestLocalCancel: vi.fn(() => ({ phase: nextPhase })),
  }
  const ids = { current: initialIds }
  const callbacks = {
    onCleaningUp: vi.fn(),
    onTooLate: vi.fn(),
    onWritebackFailed: vi.fn(),
    onWritebackSucceeded: vi.fn(),
    onAbortDrained: vi.fn(),
    onWalletMissing: vi.fn(),
  }
  return {
    wallet,
    ids,
    callbacks,
    setPhase: (phase) => {
      nextPhase = phase
    },
  }
}

function renderHookFor(
  harness: Harness,
  override: Partial<UseInFlowCancelInputs> = {},
) {
  return renderHook(() =>
    useInFlowCancel({
      wallet: harness.wallet,
      kind: "send",
      getIds: () => harness.ids.current,
      onCleaningUp: harness.callbacks.onCleaningUp,
      onTooLate: harness.callbacks.onTooLate,
      onWritebackFailed: harness.callbacks.onWritebackFailed,
      onWritebackSucceeded: harness.callbacks.onWritebackSucceeded,
      onAbortDrained: harness.callbacks.onAbortDrained,
      onWalletMissing: harness.callbacks.onWalletMissing,
      ...override,
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cancelPreSubmitByQueueId.mockImplementation(() => Promise.resolve())
  // Reset the in-memory listener registry so subscriptions from one test
  // don't leak into the next.
  mocks.listeners.clear()
  // Default to a truthy "context registered" so existing tests don't trip
  // the immediate-clear sync flush. Tests that exercise the race set this
  // to undefined explicitly via mocks.setCurrentContext(undefined).
  mocks.setCurrentContext({ stub: "active-context" })
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ---- Tests --------------------------------------------------------------

describe("useInFlowCancel — happy path", () => {
  it("'aborted-local' fires onCleaningUp(ids), phased emit, and writeback in order", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })

    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledWith({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_op_1",
      phase: "pre-submit",
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-abc")
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
  })

  it("'too-late' fires onTooLate without emit or writeback", () => {
    const h = makeHarness()
    h.setPhase("too-late")
    const { result } = renderHookFor(h)

    act(() => {
      result.current.cancel()
    })

    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onTooLate).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
    expect(h.callbacks.onCleaningUp).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })
})

describe("useInFlowCancel — synchronous ordering", () => {
  it("phased emit fires SYNCHRONOUSLY and wins the dedupe race against a later unphased emit", async () => {
    // Production timing model:
    //   1. User taps cancel.
    //   2. wallet.requestLocalCancel() returns synchronously with
    //      'aborted-local' WITHOUT emitting (the wallet's outer-catch
    //      hasn't fired yet — the prove's abortController has only just
    //      been signalled).
    //   3. Hook sync-emits phased terminal-state.
    //   4. ASYNCHRONOUSLY later, the prove's catch block fires the
    //      wallet's outer-catch unphased emit.
    //   5. Production dedupe (first-wins on (state, kind, operationId))
    //      drops the unphased emit, preserving the phased event's
    //      `phase: "pre-submit"` discriminator.
    //
    // The previous version of this test had the wallet mock fire the
    // unphased emit DURING requestLocalCancel — that inverted production
    // ordering, so its passing assertion didn't actually lock the
    // load-bearing invariant.
    const h = makeHarness()
    h.setPhase("aborted-local")
    // Wallet mock does NOT emit — matches production behavior of
    // requestLocalCancel which only signals abort.
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })

    // After the hook's synchronous portion: exactly one emit (phased).
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState.mock.calls[0]?.[0]).toEqual({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_op_1",
      phase: "pre-submit",
    })
    const phasedEmitOrder = mocks.emitTerminalState.mock.invocationCallOrder[0]!
    const writebackOrder = mocks.cancelPreSubmitByQueueId.mock.invocationCallOrder[0]!
    // Phased emit fired before the async writeback was dispatched.
    expect(phasedEmitOrder).toBeLessThan(writebackOrder)

    // Now simulate the wallet's outer-catch firing its unphased emit in a
    // later microtask — production timing.
    await act(async () => {
      mocks.emitTerminalState({
        state: "cancelled-local",
        kind: "send",
        operationId: "send_op_1",
      })
    })
    // Both emits are recorded by the spy (the mock doesn't dedupe — that's
    // production's job). What matters: the phased call landed FIRST.
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(2)
    expect(mocks.emitTerminalState.mock.calls[0]?.[0]).toMatchObject({
      phase: "pre-submit",
    })
    // Second call has no phase (unphased) — order confirms phased wins.
    expect(mocks.emitTerminalState.mock.calls[1]?.[0]).not.toHaveProperty("phase")
  })
})

describe("useInFlowCancel — defensive branches", () => {
  it("wallet undefined → fires onWalletMissing, no requestLocalCancel call", () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHook(() =>
      useInFlowCancel({
        wallet: undefined,
        kind: "send",
        getIds: () => h.ids.current,
        onCleaningUp: h.callbacks.onCleaningUp,
        onTooLate: h.callbacks.onTooLate,
        onWritebackFailed: h.callbacks.onWritebackFailed,
        onWritebackSucceeded: h.callbacks.onWritebackSucceeded,
        onWalletMissing: h.callbacks.onWalletMissing,
      }),
    )

    act(() => {
      result.current.cancel()
    })

    expect(h.callbacks.onWalletMissing).toHaveBeenCalledTimes(1)
    expect(h.wallet.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("getIds returns null + 'aborted-local' → wallet still called, onCleaningUp(null), no emit, no writeback", () => {
    const h = makeHarness(null)
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    act(() => {
      result.current.cancel()
    })

    // Wallet IS called unconditionally (defensive — preserves usePaymentFlow's
    // existing call shape even when the per-flow ref isn't set).
    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(1)
    // onCleaningUp fires with null so the consumer can transition step.
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledWith(null)
    // But emit + writeback are skipped (no queueId to cancel).
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("'no-active-prove' is a silent no-op", () => {
    const h = makeHarness()
    h.setPhase("no-active-prove")
    const { result } = renderHookFor(h)

    act(() => {
      result.current.cancel()
    })

    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onCleaningUp).not.toHaveBeenCalled()
    expect(h.callbacks.onTooLate).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("'suspended-no-op' is a silent no-op", () => {
    const h = makeHarness()
    h.setPhase("suspended-no-op")
    const { result } = renderHookFor(h)

    act(() => {
      result.current.cancel()
    })

    expect(h.callbacks.onCleaningUp).not.toHaveBeenCalled()
    expect(h.callbacks.onTooLate).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })
})

describe("useInFlowCancel — onCleaningUp throws", () => {
  it("throwing onCleaningUp does NOT strand the aborted prove — phased emit + writeback still fire", async () => {
    // Codex SHOULD-FIX: requestLocalCancel has already signalled abort by
    // the time onCleaningUp runs. If the consumer's setStep throws (React
    // setters normally don't, but the hook is shared infrastructure), we
    // must NOT skip the phased emit + writeback — that would leave the
    // row in pre-submit state forever with no way to recover.
    const h = makeHarness()
    h.setPhase("aborted-local")
    h.callbacks.onCleaningUp.mockImplementation(() => {
      throw new Error("setStep blew up")
    })
    // Suppress the expected console.error to keep test output clean.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const { result } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })

    // The throw was caught — wallet was called, hook proceeded.
    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    // Phased emit fired despite the throw.
    expect(mocks.emitTerminalState).toHaveBeenCalledWith({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_op_1",
      phase: "pre-submit",
    })
    // Writeback fired despite the throw.
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-abc")
    // Diagnostic landed.
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("[useInFlowCancel] onCleaningUp threw"),
      expect.any(Error),
    )

    errorSpy.mockRestore()
  })
})

describe("useInFlowCancel — writeback failure path", () => {
  it("writeback rejects → onWritebackFailed receives error and ids, after onCleaningUp + emit fired", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const writebackError = new Error("storage offline")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(writebackError),
    )
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })

    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledWith(writebackError, {
      queueId: "q-abc",
      operationId: "send_op_1",
    })
  })
})

describe("useInFlowCancel — double-tap latch", () => {
  it("two cancels in the same tick fire requestLocalCancel TWICE but emit + writeback fire ONCE", () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    act(() => {
      // Both calls happen synchronously inside the same React batch.
      result.current.cancel()
      result.current.cancel()
    })

    // Wallet.requestLocalCancel returns 'aborted-local' both times — the
    // wallet doesn't clear ctx.state after abort.
    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(2)
    // But the latch suppresses the second invocation's onCleaningUp + emit
    // + writeback dispatch.
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(1)
  })

  it("cancel → resetCancelLatch → cancel re-acquires the latch and dispatches normally", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)

    // Consumer's cleaning-up release effect calls resetCancelLatch.
    act(() => {
      result.current.resetCancelLatch()
    })

    // Fresh cancel should re-acquire the latch and dispatch.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }
    await act(async () => {
      result.current.cancel()
    })

    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(2)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(2)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenLastCalledWith("q-def")
  })

  it("writeback failure auto-resets the latch BEFORE invoking onWritebackFailed", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")

    // Capture the latch state at the moment onWritebackFailed fires.
    let latchAtFailureTime: boolean | null = null
    h.callbacks.onWritebackFailed.mockImplementation(() => {
      // Try a fresh cancel inside the failure callback — if the latch were
      // still set, this would be a no-op. The latch is reset BEFORE the
      // callback runs, so this should re-acquire it.
      result.current.cancel()
      latchAtFailureTime = false // implicit: cancel re-fired = latch was clear
    })

    const writebackError = new Error("storage offline")
    mocks.cancelPreSubmitByQueueId
      .mockImplementationOnce(() => Promise.reject(writebackError))
      .mockImplementationOnce(() => Promise.resolve())

    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
      // Let the rejected writeback propagate.
      await Promise.resolve()
      await Promise.resolve()
    })

    // First cancel: requestLocalCancel + onCleaningUp + emit + writeback (rejected).
    // Failure callback fires → latch already reset → recursive cancel re-acquires
    // and fires its own onCleaningUp + emit + writeback (resolved).
    expect(h.wallet.requestLocalCancel).toHaveBeenCalledTimes(2)
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(2)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(2)
    expect(latchAtFailureTime).toBe(false)
  })
})

describe("useInFlowCancel — stale cancel.catch (round-5 SHOULD-FIX)", () => {
  it("cancel A's late writeback failure AFTER resetCancelLatch does NOT fire onWritebackFailed (stale-owner gate)", async () => {
    // Sequence:
    //   1. Cancel A → A's writeback dispatched (in flight, will reject).
    //   2. Consumer's release effect fires resetCancelLatch (mimics
    //      operation-context-change with context: undefined when the
    //      wallet's outer-catch writes terminal-state).
    //   3. A's writeback rejects late → .catch sees cancelLatchRef = false
    //      and skips onWritebackFailed + ref mutation.
    const h = makeHarness()
    h.setPhase("aborted-local")
    let rejectA: (err: unknown) => void = () => {}
    const aWritebackPromise = new Promise<void>((_, reject) => {
      rejectA = reject
    })
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => aWritebackPromise)
    const { result } = renderHookFor(h)

    act(() => {
      result.current.cancel()
    })
    // Sanity: cancel fired normally — STEP 1+2+3 all happened.
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-abc")

    // Step 2: consumer release effect fires.
    act(() => {
      result.current.resetCancelLatch()
    })

    // Step 3: A's writeback rejects late.
    const aError = new Error("A writeback rejected late")
    await act(async () => {
      rejectA(aError)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Stale-owner gate held: onWritebackFailed NOT called.
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
    // Ref untouched — a subsequent retry has nothing to retry.
    mocks.cancelPreSubmitByQueueId.mockClear()
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("cancel A's late writeback failure AFTER B's cancel STARTED (but before B settles) does NOT clobber (token-identity gate)", async () => {
    // Codex round-6 MUST-FIX: a boolean cancelLatchRef gate is
    // insufficient because B's STEP 1 re-acquires the latch BEFORE A's
    // older writeback rejects — A's stale .catch would see latch=true
    // and pass the gate, then clobber B's in-flight ownership. The
    // token-identity gate distinguishes A's vs B's ownership.
    //
    // Sequence:
    //   1. Cancel A → A's writeback dispatched, in flight (will reject).
    //   2. Consumer release → resetCancelLatch (clears A's token).
    //   3. Cancel B → B's STEP 1 mints a fresh token, B's writeback in flight.
    //   4. A's writeback rejects late → A's .catch sees the CURRENT token
    //      is B's (not A's) → identity mismatch → SKIP everything.
    //   5. (Bonus) B's writeback resolves later → no events fired (no
    //      consumer notification on success, just the storage write).
    //   6. Then re-cancel B (another row) → it should still work normally.
    const h = makeHarness()
    h.setPhase("aborted-local")
    let rejectA: (err: unknown) => void = () => {}
    const aPromise = new Promise<void>((_, reject) => {
      rejectA = reject
    })
    let resolveB: () => void = () => {}
    const bPromise = new Promise<void>((resolve) => {
      resolveB = resolve
    })
    mocks.cancelPreSubmitByQueueId
      .mockImplementationOnce(() => aPromise) // A
      .mockImplementationOnce(() => bPromise) // B (won't settle yet)

    const { result } = renderHookFor(h)
    act(() => {
      result.current.cancel() // A
    })

    // Consumer release.
    act(() => {
      result.current.resetCancelLatch()
    })

    // Cancel B (token rotates). B's writeback is still in flight.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    act(() => {
      result.current.cancel() // B
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(2)

    // Now A rejects — at this moment cancelAttemptRef holds B's token.
    h.callbacks.onWritebackFailed.mockClear()
    const aError = new Error("A late reject (B in flight)")
    await act(async () => {
      rejectA(aError)
      await Promise.resolve()
      await Promise.resolve()
    })
    // Token-identity gate held: A's stale .catch was skipped.
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()

    // Bonus: B's writeback resolves successfully — no callback fires
    // (cancel's success path has no .then).
    h.callbacks.onWritebackSucceeded.mockClear()
    await act(async () => {
      resolveB()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(h.callbacks.onWritebackSucceeded).not.toHaveBeenCalled()
    // Ref unchanged — neither A nor B's failure was recorded.
    mocks.cancelPreSubmitByQueueId.mockClear()
    await act(async () => {
      result.current.retryWriteback()
    })
    // No retry to perform (writebackFailedIdsRef stayed null since both
    // cancellations were either stale-skipped (A) or successful (B)).
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("cancel A's late writeback failure AFTER B's cancel failed does NOT clobber B's failed-state", async () => {
    // The full multi-row interleave for the cancel.catch race:
    //   1. Cancel A → A's writeback in flight.
    //   2. Consumer release fires (resetCancelLatch).
    //   3. Cancel B → B's writeback fails first → ref = B, B's callback fires.
    //   4. A's writeback rejects late → must NOT overwrite ref OR fire callback.
    const h = makeHarness()
    h.setPhase("aborted-local")
    let rejectA: (err: unknown) => void = () => {}
    const aWritebackPromise = new Promise<void>((_, reject) => {
      rejectA = reject
    })
    // Two pending writebacks: A (manual control), B (immediate reject).
    mocks.cancelPreSubmitByQueueId
      .mockImplementationOnce(() => aWritebackPromise) // A
      .mockImplementationOnce(() => Promise.reject(new Error("B failed"))) // B

    const { result } = renderHookFor(h)
    act(() => {
      result.current.cancel() // A
    })

    // Consumer releases (mimics operation-context-change).
    act(() => {
      result.current.resetCancelLatch()
    })

    // Rotate to row B and cancel B.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel() // B
      await Promise.resolve()
      await Promise.resolve()
    })
    // B's failure landed.
    expect(h.callbacks.onWritebackFailed).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "B failed" }),
      { queueId: "q-def", operationId: "send_op_2" },
    )

    // Now A's writeback rejects late.
    h.callbacks.onWritebackFailed.mockClear()
    const aError = new Error("A late reject")
    await act(async () => {
      rejectA(aError)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Stale-owner gate held: onWritebackFailed NOT called for A.
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
    // Ref still points to B — a fresh retry targets B's queueId.
    mocks.cancelPreSubmitByQueueId.mockClear()
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-def")
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalledWith("q-abc")
  })
})

describe("useInFlowCancel — retryWriteback", () => {
  // Helper: drive the hook to the failed-writeback state so a subsequent
  // retryWriteback() actually fires (the new gate requires
  // writebackFailedIdsRef to be non-null). Mirrors the production
  // sequence: cancel → writeback rejects → user sees failed-cancel UI →
  // user taps "Retry cancel".
  const driveToFailedWriteback = async (
    h: Harness,
    result: { current: { cancel: () => void } },
  ) => {
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("initial writeback failed")),
    )
    await act(async () => {
      result.current.cancel()
    })
    // Sanity-check: the failed cancel registered.
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledTimes(1)
    // Reset spies so the retry assertions below see only retry-driven calls.
    h.callbacks.onWritebackFailed.mockClear()
    h.callbacks.onWritebackSucceeded.mockClear()
    mocks.emitTerminalState.mockClear()
    mocks.cancelPreSubmitByQueueId.mockClear()
  }

  it("retryWriteback success: fires phased emit + onWritebackSucceeded, no requestLocalCancel call", async () => {
    const h = makeHarness()
    const { result } = renderHookFor(h)
    await driveToFailedWriteback(h, result)
    h.wallet.requestLocalCancel.mockClear()

    await act(async () => {
      result.current.retryWriteback()
    })

    expect(h.wallet.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledWith({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_op_1",
      phase: "pre-submit",
    })
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
  })

  it("retryWriteback failure: fires onWritebackFailed, no emit, no onWritebackSucceeded", async () => {
    const h = makeHarness()
    const { result } = renderHookFor(h)
    await driveToFailedWriteback(h, result)

    const retryError = new Error("relayer down")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(retryError),
    )

    await act(async () => {
      result.current.retryWriteback()
    })

    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(h.callbacks.onWritebackSucceeded).not.toHaveBeenCalled()
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledWith(retryError, {
      queueId: "q-abc",
      operationId: "send_op_1",
    })
  })

  it("retryWriteback uses the FAILED row's ids even after the consumer's ref rotated to a different row (multi-row contamination guard)", async () => {
    // Codex round-2 SHOULD-FIX: a late failure from an older cancel must
    // NOT cause retry to write CANCELLED to a different in-flight row.
    // Sequence:
    //   1. Cancel row A (queueId: q-abc, op: send_op_1) → A's writeback rejects.
    //   2. Consumer's ref rotates to row B (queueId: q-def, op: send_op_2)
    //      because the user moved on to a fresh send.
    //   3. retryWriteback() must use A's stored ids, NOT B's current ids.
    const h = makeHarness()
    const { result } = renderHookFor(h)
    await driveToFailedWriteback(h, result)
    // Simulate the consumer's ref rotating to row B.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }

    await act(async () => {
      result.current.retryWriteback()
    })

    // Retry fired — but against ROW A's queueId, not row B's.
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-abc")
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalledWith("q-def")
    expect(mocks.emitTerminalState).toHaveBeenCalledWith({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_op_1", // A's op id, NOT B's
      phase: "pre-submit",
    })
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
  })

  it("retry A succeeding AFTER B's cancel failed does NOT clobber B's failed-state (identity-gated clear)", async () => {
    // Codex round-3 SHOULD-FIX: the retry's .then must NOT
    // unconditionally clear writebackFailedIdsRef — between dispatch and
    // resolution, a newer cancel may have failed and written its own ids.
    // Sequence:
    //   1. Cancel A → A fails → ref = A's ids
    //   2. Retry A starts (in flight)
    //   3. User releases, starts cancel B → B fails → ref = B's ids
    //   4. Retry A resolves → must NOT clear ref (B's failed state stays)
    //   5. Subsequent retry must use B's ids, not be a no-op
    const h = makeHarness()
    const { result } = renderHookFor(h)
    await driveToFailedWriteback(h, result) // ref now = A's ids

    // Step 2: retry A starts but doesn't resolve yet.
    let resolveRetryA: () => void = () => {}
    const retryAPromise = new Promise<void>((resolve) => {
      resolveRetryA = resolve
    })
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => retryAPromise)
    act(() => {
      result.current.retryWriteback()
    })

    // Step 3: rotate to row B and cancel B with a failing writeback.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }
    // Reset cancelLatchRef (release-effect equivalent) so cancel B can fire.
    act(() => {
      result.current.resetCancelLatch()
    })
    h.setPhase("aborted-local")
    const bWritebackError = new Error("B failed")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(bWritebackError),
    )
    await act(async () => {
      result.current.cancel()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Sanity: B's failure callback fired with B's ids — ref now = B's ids.
    expect(h.callbacks.onWritebackFailed).toHaveBeenLastCalledWith(
      bWritebackError,
      { queueId: "q-def", operationId: "send_op_2" },
    )

    // Step 4: now resolve A's retry. Without the identity gate, this would
    // clear writebackFailedIdsRef AND fire onWritebackSucceeded(A) — the
    // latter would clobber B's visible failed-cancel state via setStep
    // ("cleaning-up"). With the gate, the entire .then body is skipped.
    h.callbacks.onWritebackSucceeded.mockClear()
    h.callbacks.onWritebackFailed.mockClear()
    mocks.cancelPreSubmitByQueueId.mockClear()
    mocks.emitTerminalState.mockClear()
    await act(async () => {
      resolveRetryA()
      await Promise.resolve()
      await Promise.resolve()
    })
    // A's success callback did NOT fire — would have clobbered B's UI.
    expect(h.callbacks.onWritebackSucceeded).not.toHaveBeenCalled()
    // No redundant emit either (the original cancel A's STEP 2 already
    // fired the phased emit for A; provingProgress dedupes anyway, but
    // the gate skips the redundant call entirely).
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()

    // Step 5: a fresh retry must now use B's ids (the ref still points to B).
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-def")
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenLastCalledWith({
      queueId: "q-def",
      operationId: "send_op_2",
    })
  })

  it("retry A failing AFTER B's cancel failed does NOT overwrite B's ids with A's (identity-gated re-set)", async () => {
    // Inverse of the previous test: retry A's .catch must NOT
    // unconditionally re-set writebackFailedIdsRef to A's ids — if a newer
    // failure (B) has already claimed the ref, A's late re-set would
    // erase B's failed-state.
    //
    // Sequence:
    //   1. Cancel A → A fails → ref = A's ids
    //   2. Retry A starts (in flight, will reject)
    //   3. User starts cancel B → B fails → ref = B's ids
    //   4. Retry A rejects → must NOT overwrite ref with A's ids
    //   5. A subsequent retry must use B's ids
    const h = makeHarness()
    const { result } = renderHookFor(h)
    await driveToFailedWriteback(h, result) // ref now = A's ids

    let rejectRetryA: (err: unknown) => void = () => {}
    const retryAPromise = new Promise<void>((_, reject) => {
      rejectRetryA = reject
    })
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => retryAPromise)
    act(() => {
      result.current.retryWriteback()
    })

    // Cancel B with a failing writeback.
    h.ids.current = { queueId: "q-def", operationId: "send_op_2" }
    act(() => {
      result.current.resetCancelLatch()
    })
    h.setPhase("aborted-local")
    const bError = new Error("B failed")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(bError),
    )
    await act(async () => {
      result.current.cancel()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Reject A's retry NOW that B's failure has claimed the ref.
    // Without the identity gate, A's late .catch would (1) overwrite B's
    // ref with A's ids AND (2) fire onWritebackFailed(A's error, A's ids),
    // overwriting B's visible error message in the failed-cancel UI. With
    // the gate, the entire .catch body is skipped.
    h.callbacks.onWritebackFailed.mockClear()
    mocks.cancelPreSubmitByQueueId.mockClear()
    const aRetryError = new Error("A retry failed")
    await act(async () => {
      rejectRetryA(aRetryError)
      await Promise.resolve()
      await Promise.resolve()
    })
    // A's failure callback did NOT fire — would have clobbered B's error.
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()

    // Ref still points to B, so a subsequent retry targets B.
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    h.callbacks.onWritebackSucceeded.mockClear()
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("q-def")
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledWith({
      queueId: "q-def",
      operationId: "send_op_2",
    })
  })

  it("retryWriteback BEFORE any cancel attempt is a silent no-op (writebackFailedIdsRef gate)", async () => {
    // Codex SHOULD-FIX: a stray "Retry cancel" tap from a still-live row
    // (e.g. SwiftUI bridge bug exposing the prop while flowStep === 'sending')
    // must NOT write CANCELLED to the row. Without the gate, the previous
    // implementation would call cancelPreSubmitByQueueId for the live queueId
    // with no abort having been signalled.
    const h = makeHarness()
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.retryWriteback()
    })

    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(h.callbacks.onWritebackSucceeded).not.toHaveBeenCalled()
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
  })

  it("retryWriteback AFTER a successful cancel is a silent no-op (gate clears on success)", async () => {
    // The very common case: cancel succeeds first time, the user is
    // already moved out of the failed-cancel UI, but the prop is still
    // wired. A second tap (from stale UI) must not re-fire the writeback.
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })
    // Sanity: the cancel succeeded (no failure callback).
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()

    mocks.cancelPreSubmitByQueueId.mockClear()
    mocks.emitTerminalState.mockClear()
    h.callbacks.onWritebackSucceeded.mockClear()

    await act(async () => {
      result.current.retryWriteback()
    })

    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(h.callbacks.onWritebackSucceeded).not.toHaveBeenCalled()
  })
})

describe("useInFlowCancel — already-terminal idempotency", () => {
  it("storage-layer idempotency: writeback resolves on already-terminal row, hook surfaces no error", async () => {
    // Simulate the storage layer's own idempotency handling — cancelByLocalId /
    // updateTransactionCompletion are monotonic on already-terminal rows and
    // resolve quietly. The hook should NOT see this as a failure.
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })

    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()
  })
})

describe("useInFlowCancel — onAbortDrained + drainPendingRef (U1)", () => {
  it("happy path: cancel → BB drain emit → onAbortDrained fires with the captured ids", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // BB native finishes draining — wallet's clearOperationContext fires.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })

    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })

    // Second cancel after drain re-acquires the latch (drainPendingRef +
    // cancelAttemptRef both nulled by the flush helper).
    h.ids.current = { queueId: "q-2", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("writeback-fail then BB drain: drainPendingRef survives the .catch and onAbortDrained still fires", async () => {
    // Codex round-1 MUST-FIX: writeback `.catch` clears `cancelAttemptRef`
    // (auto-release for Retry tap) but MUST leave `drainPendingRef` set so
    // the eventual BB drain still releases the latch + cleans consumer refs.
    // Without the split, the failure path would eat the drain signal.
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("storage offline")),
    )
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // Now BB drains. onAbortDrained MUST fire despite the latch being null
    // (cleared by the writeback .catch).
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })

    // And a subsequent cancel re-acquires (drainPendingRef now null).
    h.ids.current = { queueId: "q-2", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("null-ids cancel + BB drain: onAbortDrained(null) fires", async () => {
    // Codex round-2 MUST-FIX: the wrapper sentinel `{ ids: null }`
    // distinguishes "no drain pending" (ref null) from "drain pending with
    // null ids" (ref `{ ids: null }`). Without it, the pre-context-window
    // cancel path would leave cancelAttemptRef stuck forever.
    const h = makeHarness(null)
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledWith(null)
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // BB drains.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledWith(null)

    // Subsequent cancel re-acquires.
    h.ids.current = { queueId: "q-recovered", operationId: "send_op_recovered" }
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("null-ids cancel with synchronous immediate-clear: onAbortDrained(null) fires inline inside cancel()", async () => {
    // Codex round-3 MUST-FIX: the sync-check must run AFTER onCleaningUp and
    // BEFORE the null-ids early return, so null-ids cancels also release the
    // latch when the context is already undefined.
    mocks.setCurrentContext(undefined)
    const h = makeHarness(null)
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })
    // Both callbacks fired synchronously inside cancel().
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledWith(null)
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledWith(null)
    // Subsequent cancel re-acquires immediately (latch released by flush).
    h.ids.current = { queueId: "q-recovered", operationId: "send_op_recovered" }
    mocks.setCurrentContext({ stub: "fresh-prove" })
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("non-null-ids cancel with synchronous immediate-clear: call order is onCleaningUp → onAbortDrained → emit → writeback DISPATCH", async () => {
    // Codex round-4 MUST-FIX: the helper runs AFTER onCleaningUp and BEFORE
    // the null-ids return / phased emit / writeback scheduling.
    //
    // Note on writeback ordering (r1 test clarification): vitest's
    // `invocationCallOrder` is a monotonic global counter incremented
    // when each spy is INVOKED. The `cancelPreSubmitByQueueId(...)` call
    // is invoked synchronously inside `cancel()` even though it returns
    // a Promise that resolves asynchronously. So `writebackOrder` here
    // is the DISPATCH order (when the function was called), not the
    // SETTLEMENT order (when its `.then` / `.catch` resolved). The
    // assertion locks the synchronous sequence inside cancel(); the
    // post-resolution chain is covered by other tests.
    mocks.setCurrentContext(undefined)
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
    })

    const cleanupOrder = h.callbacks.onCleaningUp.mock.invocationCallOrder[0]!
    const drainedOrder = h.callbacks.onAbortDrained.mock.invocationCallOrder[0]!
    const emitOrder = mocks.emitTerminalState.mock.invocationCallOrder[0]!
    const writebackOrder = mocks.cancelPreSubmitByQueueId.mock.invocationCallOrder[0]!

    expect(cleanupOrder).toBeLessThan(drainedOrder)
    expect(drainedOrder).toBeLessThan(emitOrder)
    expect(emitOrder).toBeLessThan(writebackOrder)
  })

  it("writeback failure suppressed after sync immediate-clear: onWritebackFailed is NOT called", async () => {
    // Codex round-4 accepted semantics + round-5 clarification: when BB
    // drains inline (sync flush), cancelAttemptRef is nulled BEFORE the
    // writeback `.catch` can run. The existing stale-owner gate bails on
    // null latch — onWritebackFailed is never invoked, writebackFailedIdsRef
    // stays null. This is intentional: the user already moved on.
    mocks.setCurrentContext(undefined)
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("late storage error")),
    )
    const { result } = renderHookFor(h)

    await act(async () => {
      result.current.cancel()
      // Let the rejected writeback propagate.
      await Promise.resolve()
      await Promise.resolve()
    })

    // Sync flush fired before the writeback rejected; the .catch gate bails.
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onWritebackFailed).not.toHaveBeenCalled()

    // Stale failure left writebackFailedIdsRef null → retry is a no-op.
    mocks.cancelPreSubmitByQueueId.mockClear()
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("operation-context-change with non-undefined context: onAbortDrained NOT called", () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)
    act(() => {
      result.current.cancel()
    })

    // A new prove starting up (registerOperationContext) emits with a real
    // context, not undefined. The handler must ignore this.
    act(() => {
      mocks.emit("operation-context-change", { context: { stub: "fresh-prove" } })
    })
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
  })

  it("operation-context-change with undefined BEFORE any cancel: onAbortDrained NOT called (orthogonality)", () => {
    const h = makeHarness()
    renderHookFor(h)

    // Normal-tx-completion drain — no cancel was issued, drainPendingRef is
    // null, handler gates out via the helper's null check.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
  })

  it("hook unmount: cleanup unsubscribes from operation-context-change (no leaked listener)", () => {
    const h = makeHarness()
    const { unmount } = renderHookFor(h)
    expect(mocks.on).toHaveBeenCalledWith("operation-context-change", expect.any(Function))
    const offCallsBefore = mocks.off.mock.calls.length

    unmount()

    // Subscription cleanup fired.
    expect(mocks.off.mock.calls.length).toBe(offCallsBefore + 1)
    expect(mocks.off).toHaveBeenLastCalledWith(
      "operation-context-change",
      expect.any(Function),
    )

    // Emit after unmount: no listener should fire (verified by listeners map
    // being empty for this event).
    mocks.emit("operation-context-change", { context: undefined })
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
  })

  it("resubscription invariant: re-rendering with a new onAbortDrained reference does NOT resubscribe, AND the LATEST callback fires on drain", () => {
    const h = makeHarness()
    const callbacks: ReturnType<typeof vi.fn>[] = [vi.fn()]
    h.setPhase("aborted-local")
    const { result, rerender } = renderHook(
      ({ cb }: { cb: () => void }) =>
        useInFlowCancel({
          wallet: h.wallet,
          kind: "send",
          getIds: () => h.ids.current,
          onCleaningUp: h.callbacks.onCleaningUp,
          onTooLate: h.callbacks.onTooLate,
          onWritebackFailed: h.callbacks.onWritebackFailed,
          onAbortDrained: cb,
        }),
      { initialProps: { cb: callbacks[0]! } },
    )
    const onCalls0 = mocks.on.mock.calls.length

    for (let i = 0; i < 5; i++) {
      const next = vi.fn()
      callbacks.push(next)
      rerender({ cb: next })
    }

    // No additional subscriptions (the empty-deps useEffect did not re-run).
    expect(mocks.on.mock.calls.length).toBe(onCalls0)

    // Critical assertion (Codex round-r1 MUST-FIX): drive a cancel via the
    // LATEST render's result.current, emit drain, and assert ONLY the
    // newest onAbortDrained fired. Without the latest-callback ref pattern
    // this would fail because the captured handler would call the FIRST
    // render's stale callback.
    act(() => {
      result.current.cancel()
    })
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    const newest = callbacks[callbacks.length - 1]!
    expect(newest).toHaveBeenCalledTimes(1)
    expect(newest).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
    // None of the older callbacks fired.
    for (let i = 0; i < callbacks.length - 1; i++) {
      expect(callbacks[i]).not.toHaveBeenCalled()
    }
  })

  it("hook unmount mid-drain (latch held): cleanup unsubscribes, late drain emit does not fire onAbortDrained", async () => {
    // Codex r1 MUST-FIX: the existing 'cleanup unsubscribes' test only
    // covers cold-state unmount (no cancel ever issued). This test
    // exercises the realistic regression: user taps Cancel, modal
    // unmounts before BB drains, late drain event arrives.
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result, unmount } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })
    // Latch + drain-pending refs are held; subscription registered.
    expect(mocks.listeners.get("operation-context-change")?.size).toBe(1)

    const offCallsBefore = mocks.off.mock.calls.length
    unmount()

    // Subscription cleanup fired exactly once.
    expect(mocks.off.mock.calls.length).toBe(offCallsBefore + 1)
    expect(mocks.listeners.get("operation-context-change")?.size ?? 0).toBe(0)

    // Late drain emit after unmount: no handler attached → onAbortDrained
    // never fires; refs go out of scope with the hook instance.
    mocks.emit("operation-context-change", { context: undefined })
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
  })

  it("retry-after-drain: writeback fails → BB drains → onAbortDrained fires → user taps Retry → retry succeeds despite confirmContextRef-equivalent already cleared", async () => {
    // Codex r1 MUST-FIX: usePaymentFlow's `onRetryCancel` previously
    // early-bailed when `confirmContextRef.current` was null. After U2,
    // onAbortDrained may have cleared the equivalent ref before the
    // user taps Retry. This hook-level test verifies the retry path
    // still works: writebackFailedIdsRef survives across the BB drain
    // (the hook never clears it from drain handlers), so retryWriteback
    // uses the captured failed ids regardless of the consumer's ref
    // state.
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("storage hiccup")),
    )
    const { result } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // BB drains AFTER writeback failure. The hook clears drainPendingRef
    // and fires onAbortDrained — the consumer would normally clear its
    // in-flight refs at this point (the U2 onAbortDrained body).
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)

    // User taps Retry. retryWriteback uses writebackFailedIdsRef, which
    // is still set to the failed ids (drain handler does NOT clear it).
    h.callbacks.onWritebackSucceeded.mockClear()
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenLastCalledWith("q-abc")
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })
  })

  it("onAbortDrained that throws: refs already cleared, subsequent cancel re-acquires (defensive try/catch)", async () => {
    // r1 reliability fix: flushAbortDrainedIfPending must wrap its
    // consumer callback in try/catch so a throwing onAbortDrained
    // cannot poison subsequent cancels by leaving the latch stuck
    // (the refs are cleared BEFORE the callback fires, so even on
    // throw the next cancel can re-acquire).
    const h = makeHarness()
    h.setPhase("aborted-local")
    h.callbacks.onAbortDrained.mockImplementation(() => {
      throw new Error("consumer onAbortDrained blew up")
    })
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const { result } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })
    // Drain emit — onAbortDrained throws but is swallowed.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("[useInFlowCancel] onAbortDrained threw"),
      expect.any(Error),
    )

    // Refs were cleared BEFORE the throwing callback fired → next cancel
    // re-acquires cleanly.
    h.ids.current = { queueId: "q-2", operationId: "send_op_2" }
    h.callbacks.onAbortDrained.mockImplementation(() => {})
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
    errorSpy.mockRestore()
  })

  it("omitted onAbortDrained: latch still auto-resets on drain (no consumer call, but next cancel re-acquires)", async () => {
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHook(() =>
      useInFlowCancel({
        wallet: h.wallet,
        kind: "send",
        getIds: () => h.ids.current,
        onCleaningUp: h.callbacks.onCleaningUp,
        onTooLate: h.callbacks.onTooLate,
        onWritebackFailed: h.callbacks.onWritebackFailed,
        // onAbortDrained omitted on purpose
      }),
    )

    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)

    // BB drains — helper still nulls the refs even without a callback.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })

    // Next cancel re-acquires the latch.
    h.ids.current = { queueId: "q-2", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("manual resetCancelLatch clears both refs and SKIPS onAbortDrained", () => {
    // resetCancelLatch is documented as "I no longer want the drain callback."
    // A subsequent drain event must NOT fire onAbortDrained for the cleared
    // attempt — manual reset is semantically a consumer-driven cancel-of-cancel.
    const h = makeHarness()
    h.setPhase("aborted-local")
    const { result } = renderHookFor(h)
    act(() => {
      result.current.cancel()
    })

    act(() => {
      result.current.resetCancelLatch()
    })

    // BB drains after manual reset — handler bails because drainPendingRef
    // was nulled by the manual reset.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
  })

  it("retry-success-BEFORE-drain: onWritebackSucceeded fires but drainPendingRef survives → onAbortDrained still fires on the later BB drain (round-2 r2 MUST-FIX)", async () => {
    // Round-2 r2 MUST-FIX (Codex): writeback-fail → retry-success path
    // must not release the consumer-side drain-pending state. The retry
    // can resolve BEFORE BB native drains (fast storage recovery + slow
    // prove drain). If the consumer clears its post-cancel guard inside
    // `onWritebackSucceeded`, a re-tap can hit `LocalProvingInFlight`.
    // This test pins the hook-side invariant the consumer relies on:
    // `drainPendingRef` (manifested as the "onAbortDrained has NOT fired
    // yet" condition) MUST survive across retry-success and fire exactly
    // once on the eventual BB drain.
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("storage hiccup")),
    )
    const { result } = renderHookFor(h)
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // User taps Retry BEFORE BB drains. retryWriteback succeeds quickly.
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledTimes(1)

    // CRITICAL: BB still has not drained. onAbortDrained MUST NOT have
    // fired yet — the hook preserves drainPendingRef across retry-success
    // so consumer guards keyed off "onAbortDrained fired?" stay LOCKED.
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()

    // BB drains. onAbortDrained fires exactly once with the captured ids.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledWith({
      queueId: "q-abc",
      operationId: "send_op_1",
    })

    // And a subsequent cancel re-acquires the latch (drainPendingRef now
    // null, cancelAttemptRef cleared by onAbortDrained's flush helper).
    h.ids.current = { queueId: "q-2", operationId: "send_op_2" }
    h.setPhase("aborted-local")
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(2)
  })

  it("consumer-guard timing contract — retry path: writeback fails, retry succeeds before BB drain, synthetic consumer guard stays LOCKED across onWritebackSucceeded (round-3 SHOULD-FIX #2)", async () => {
    // Round-3 SHOULD-FIX #2 (Codex): the round-2 r2 MUST-FIX taught
    // `usePaymentFlow.onWritebackSucceeded` to NOT clear the post-cancel
    // submit guards (`confirmContextRef`, `confirmInFlightRef`). This
    // synthetic-consumer test pins the contract at the hook level: a
    // consumer that releases its guard ONLY in `onAbortDrained` (the
    // round-2 r2 contract) sees the guard stay LOCKED through the entire
    // writeback-fail → retry-success window. Catches any future
    // re-introduction of premature ref clearing in retry-success
    // handlers.
    //
    // NOTE: A focused `usePaymentFlow` consumer test (Codex's preferred
    // SHOULD-FIX shape) would mount the actual hook with its full
    // dependency surface. That's deferred; this hook-level synthetic
    // consumer is the lighter analog and catches the same regression
    // class — any handler that clears the guard outside `onAbortDrained`
    // breaks this assertion.
    const h = makeHarness()
    h.setPhase("aborted-local")
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() =>
      Promise.reject(new Error("storage hiccup")),
    )

    // Synthetic consumer guard: released ONLY in onAbortDrained. The
    // round-2-r2 fix removed the equivalent release from
    // onWritebackSucceeded — if a regression re-adds it, this test
    // would observe `consumerGuardLocked === false` after the retry
    // step and fail.
    let consumerGuardLocked = false
    h.callbacks.onAbortDrained.mockImplementation(() => {
      consumerGuardLocked = false
    })
    // onWritebackSucceeded must NOT clear the guard (mirror the
    // post-round-2-r2 usePaymentFlow contract).
    h.callbacks.onWritebackSucceeded.mockImplementation(() => {
      // Intentionally empty — UI transitions live here in real
      // consumers, but the guard is owned by onAbortDrained.
    })

    const { result } = renderHookFor(h)

    consumerGuardLocked = true
    await act(async () => {
      result.current.cancel()
    })
    expect(h.callbacks.onWritebackFailed).toHaveBeenCalledTimes(1)
    expect(consumerGuardLocked).toBe(true)

    // Retry succeeds BEFORE BB drains.
    mocks.cancelPreSubmitByQueueId.mockImplementationOnce(() => Promise.resolve())
    await act(async () => {
      result.current.retryWriteback()
    })
    expect(h.callbacks.onWritebackSucceeded).toHaveBeenCalledTimes(1)

    // CRITICAL: guard MUST still be locked. onAbortDrained has not fired.
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
    expect(consumerGuardLocked).toBe(true)

    // BB drains → guard finally releases.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(consumerGuardLocked).toBe(false)
  })

  it("consumer-guard timing contract: between cancel() and BB drain, onAbortDrained is NOT fired — so consumer refs cleared in onAbortDrained stay LOCKED across the AbortError catch (round-2 SHOULD-FIX)", async () => {
    // Round-2 SHOULD-FIX (Codex): consumer-guard timing contract. The
    // usePaymentFlow `confirmContextRef` entry-guard (added round-2) and
    // SendFundsLinkNative `inFlightAttemptRef !== null` guard both rely
    // on the hook NOT clearing onAbortDrained-tracked consumer refs
    // synchronously when the drain is still pending in BB native. This
    // test pins the contract from a consumer's perspective: a synthetic
    // consumer-side "lock" that the consumer would release inside
    // `onAbortDrained` stays held until the `operation-context-change`
    // emit. If a future refactor were to make `onAbortDrained` fire
    // earlier (e.g. inline in cancel() unconditionally), the consumer's
    // guard would release prematurely and a fast re-tap would bypass
    // the wallet's single-flight gate.
    const h = makeHarness()
    h.setPhase("aborted-local")

    // Synthetic consumer state: locked while the cancel is in-flight,
    // released only in onAbortDrained. Models the
    // `confirmContextRef`/`inFlightAttemptRef` invariant.
    let consumerGuardLocked = false
    h.callbacks.onAbortDrained.mockImplementation(() => {
      consumerGuardLocked = false
    })

    const { result } = renderHookFor(h)

    // Consumer acquires the guard at submit time. The hook's cancel()
    // path drives the AbortError back to the submit closure; in the
    // real consumer the guard would be set BEFORE cancel — model that
    // by toggling on synchronously around the cancel call.
    consumerGuardLocked = true
    await act(async () => {
      result.current.cancel()
    })

    // Hook contract holds: onCleaningUp has fired (visible UI rolled
    // back), but onAbortDrained has NOT — consumer-guard stays LOCKED.
    expect(h.callbacks.onCleaningUp).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onAbortDrained).not.toHaveBeenCalled()
    expect(consumerGuardLocked).toBe(true)

    // A second cancel attempt at this point is no-op'd by the hook's
    // double-tap latch (cancelAttemptRef held). Mirror the consumer's
    // entry guard: the lock is still set, so a "re-submit" attempt
    // would bail at the consumer level before the hook is even reached.
    expect(consumerGuardLocked).toBe(true)

    // BB native finishes draining → onAbortDrained fires → consumer
    // guard releases. The next submit attempt is unblocked.
    act(() => {
      mocks.emit("operation-context-change", { context: undefined })
    })
    expect(h.callbacks.onAbortDrained).toHaveBeenCalledTimes(1)
    expect(consumerGuardLocked).toBe(false)
  })
})
