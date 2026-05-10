// @vitest-environment jsdom
/**
 * useInFlowCancel — covers the 4-branch state machine
 * (aborted-local / too-late / no-active-prove / suspended-no-op), the
 * synchronous-before-async ordering invariant, the double-tap latch + reset,
 * the writeback-failure auto-reset of the latch, and `retryWriteback`'s
 * success/failure paths.
 *
 * Mocks `TxLifecycleService.getInstance().cancelPreSubmitByQueueId` and
 * `provingProgress.emitTerminalState` so the hook's state machine can be
 * exercised in isolation under jsdom.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

// ---- Mocks ---------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const cancelPreSubmitByQueueId = vi.fn(() => Promise.resolve())
  const emitTerminalState = vi.fn()
  return { cancelPreSubmitByQueueId, emitTerminalState }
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
      onWalletMissing: harness.callbacks.onWalletMissing,
      ...override,
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cancelPreSubmitByQueueId.mockImplementation(() => Promise.resolve())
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
