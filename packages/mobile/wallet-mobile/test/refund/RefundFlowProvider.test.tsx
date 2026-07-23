// @vitest-environment jsdom
/**
 * RefundFlowProvider — provider state + machinery tests.
 *
 * Covers the wallet-mobile host that drives front-core's `useRefundPaylink`:
 *   - happy step transitions idle→refunding→success→idle, ids minted before
 *     any proving event is honored;
 *   - R10 operationId scoping (foreign-op events ignored; matching-op honored,
 *     including the Mining→success handoff);
 *   - pre-submit cancel terminalizes + dismisses; post-submit routes to the
 *     hook's too-late branch;
 *   - `no-active-prove` / `suspended-no-op` cancel → stuck-cleanup clears refs;
 *   - failure result → Alert + reset to idle;
 *   - the in-flight guard rejects a second `startRefund` for the same flow;
 *   - provider double-mount keeps one instance (warns, doesn't crash).
 *
 * `useRefundPaylink` is mocked to a controllable fake so we can drive the
 * `onIdsMinted` / `isCancelled` / `onPreDispatchAbortTerminalized` contract
 * and resolve `{success}` on demand. `@obsidion/proving-progress` is a tiny
 * in-memory emitter with a per-op snapshot map so the operationId gate can be
 * exercised. `react-native`'s `Alert.alert` is spied via the existing shim.
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

// ─── Mocks (declared before importing the provider) ──────────────────────

const mocks = vi.hoisted(() => {
  // ── proving-progress in-memory emitter + per-op snapshot map ──
  const listeners = new Map<string, Set<(p: unknown) => void>>()
  const snapshots = new Map<string, { stage: string | null; completed: Record<string, boolean> }>()
  const on = vi.fn((event: string, fn: (p: unknown) => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(fn)
  })
  const off = vi.fn((event: string, fn: (p: unknown) => void) => {
    listeners.get(event)?.delete(fn)
  })
  const emit = (event: string, payload: unknown) => {
    listeners.get(event)?.forEach((fn) => fn(payload))
  }
  const getCurrentStageSnapshot = vi.fn((operationId: string) => {
    const s = snapshots.get(operationId)
    return s ? { stage: s.stage, completed: { ...s.completed } } : null
  })
  // Test helper: drive a stage-start for an op id (updates snapshot + emits).
  const driveStageStart = (stage: string, operationId?: string) => {
    if (operationId !== undefined) {
      const snap = snapshots.get(operationId) ?? { stage: null, completed: {} }
      snap.stage = stage
      snapshots.set(operationId, snap)
    }
    emit("stage-start", { stage, startTime: Date.now(), operationId })
  }

  // ── useInFlowCancel's wallet handle ──
  const requestLocalCancel = vi.fn<
    () => { phase: "aborted-local" | "too-late" | "no-active-prove" | "suspended-no-op" }
  >(() => ({ phase: "aborted-local" }))

  // ── front-core TxLifecycleService (consumed by useInFlowCancel) ──
  const cancelPreSubmitByQueueId = vi.fn(() => Promise.resolve())
  const emitTerminalState = vi.fn()
  const getCurrentOperationContext = vi.fn(() => ({ stub: "active" }) as unknown)

  // ── useRefundPaylink fake ──
  // Captures the opts of the latest call + lets a test resolve the result.
  type RefundOpts = {
    isCancelled: () => boolean
    onPreDispatchAbortTerminalized?: () => void
    onIdsMinted?: (ids: { queueId: string; operationId: string }) => void
  }
  type RefundResult = { success: boolean; error?: string; queueId?: string; operationId?: string }
  const refundState: {
    lastClaimURL: string | null
    lastOpts: RefundOpts | null
    calls: number
    resolve: ((r: RefundResult) => void) | null
    reject: ((e: unknown) => void) | null
  } = { lastClaimURL: null, lastOpts: null, calls: 0, resolve: null, reject: null }
  const startRefund = vi.fn((claimURL: string, opts: RefundOpts) => {
    refundState.calls++
    refundState.lastClaimURL = claimURL
    refundState.lastOpts = opts
    return new Promise<RefundResult>((resolve, reject) => {
      refundState.resolve = resolve
      refundState.reject = reject
    })
  })

  const obsidionAccount = {
    getAddress: () => ({ toString: () => "0xaccount-A" }),
  }
  const accountState: {
    account: typeof obsidionAccount | { getAddress: () => { toString: () => string } }
  } = {
    account: obsidionAccount,
  }

  return {
    listeners,
    snapshots,
    on,
    off,
    emit,
    getCurrentStageSnapshot,
    driveStageStart,
    requestLocalCancel,
    cancelPreSubmitByQueueId,
    emitTerminalState,
    getCurrentOperationContext,
    startRefund,
    refundState,
    accountState,
  }
})

vi.mock("@obsidion/proving-progress", () => ({
  ProvingStage: {
    Simulating: "simulating",
    Witgen: "witgen",
    Proving: "proving",
    Mining: "mining",
  },
  provingProgress: {
    on: mocks.on,
    off: mocks.off,
    emitTerminalState: mocks.emitTerminalState,
    getCurrentOperationContext: mocks.getCurrentOperationContext,
    getCurrentStageSnapshot: mocks.getCurrentStageSnapshot,
  },
}))

vi.mock("@obsidion/front-core", () => ({
  useRefundPaylink: () => ({ startRefund: mocks.startRefund, isRefunding: false }),
  useAztecContext: () => ({
    obsidionWallet: { requestLocalCancel: mocks.requestLocalCancel },
  }),
  useAccountContext: () => ({ obsidionAccount: mocks.accountState.account }),
  // useInFlowCancel imports TxLifecycleService from @obsidion/front-core.
  TxLifecycleService: {
    getInstance: () => ({ cancelPreSubmitByQueueId: mocks.cancelPreSubmitByQueueId }),
  },
}))

import { RefundFlowProvider } from "../../src/refund/RefundFlowProvider"
import { useRefundFlow, type RefundFlowValue } from "../../src/refund/useRefundFlow"
import { Alert } from "../shims/reactNative"

// ─── Harness ─────────────────────────────────────────────────────────────

let captured: RefundFlowValue | null = null
let frameCallbacks: FrameRequestCallback[] = []
let nextFrameHandle = 1

function Probe() {
  captured = useRefundFlow()
  return null
}

function renderProvider() {
  return render(
    <RefundFlowProvider>
      <Probe />
    </RefundFlowProvider>,
  )
}

const IDS = { queueId: "q-refund-1", operationId: "paylink-refund_1" }

beforeEach(() => {
  vi.clearAllMocks()
  frameCallbacks = []
  nextFrameHandle = 1
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    frameCallbacks.push(cb)
    return nextFrameHandle++
  })
  mocks.listeners.clear()
  mocks.snapshots.clear()
  captured = null
  mocks.refundState.lastClaimURL = null
  mocks.refundState.lastOpts = null
  mocks.refundState.calls = 0
  mocks.refundState.resolve = null
  mocks.refundState.reject = null
  mocks.requestLocalCancel.mockReturnValue({ phase: "aborted-local" })
  mocks.cancelPreSubmitByQueueId.mockImplementation(() => Promise.resolve())
  mocks.accountState.account = {
    getAddress: () => ({ toString: () => "0xaccount-A" }),
  }
  ;(globalThis as unknown as { __obsidionRefundFlowMounts?: number }).__obsidionRefundFlowMounts = 0
})

afterEach(() => {
  vi.restoreAllMocks()
})

// Resolve the pending refund promise from the provider's async IIFE.
async function resolveRefund(result: { success: boolean; error?: string }) {
  await act(async () => {
    mocks.refundState.resolve?.(result)
    await Promise.resolve()
    await Promise.resolve()
  })
}

// Two-step contract: `startRefund` opens the confirm sheet on the next frame;
// `confirmRefund` runs the SDK dispatch.
function startAndConfirm(claimURL: string, amount = "$10.00") {
  act(() => {
    captured!.startRefund(claimURL, amount)
  })
  flushAnimationFrame()
  act(() => {
    captured!.confirmRefund()
  })
}

function flushAnimationFrame() {
  const callbacks = frameCallbacks.splice(0)
  act(() => {
    for (const cb of callbacks) cb(performance.now())
  })
}

// ─── Tests ─────────────────────────────────────────────────────────────

describe("RefundFlowProvider — happy path", () => {
  it("step transitions idle → confirm → refunding → idle; ids minted before any honored event", async () => {
    renderProvider()
    expect(captured!.step).toBe("idle")

    // Tap stashes the refund; the confirm sheet opens after the native tap
    // settles so it can layer over the existing tx-detail surface.
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$25.00")
    })
    expect(captured!.step).toBe("idle")
    expect(captured!.refundAmount).toBe("$25.00")
    expect(mocks.startRefund).not.toHaveBeenCalled()

    flushAnimationFrame()
    expect(captured!.step).toBe("confirm")
    expect(captured!.refundAmount).toBe("$25.00")
    expect(mocks.startRefund).not.toHaveBeenCalled()

    // Confirm → dispatch.
    act(() => {
      captured!.confirmRefund()
    })
    expect(captured!.step).toBe("refunding")
    expect(mocks.startRefund).toHaveBeenCalledWith("paylink.zk.money/claim#abc", expect.any(Object))

    // ids minted by the hook BEFORE dispatch.
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    await resolveRefund({ success: true })
    expect(captured!.step).toBe("idle")
    expect(captured!.provingStage).toBe("")
  })

  it("a matching-op Mining event dismisses the modal (handoff to the activity feed)", async () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    act(() => {
      mocks.driveStageStart("mining", IDS.operationId)
    })
    expect(captured!.step).toBe("idle")
    expect(captured!.provingStage).toBe("")
  })
})

describe("RefundFlowProvider — confirm step", () => {
  it("defers opening confirm until the next frame", () => {
    renderProvider()
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$42.00")
    })
    expect(captured!.step).toBe("idle")
    expect(captured!.refundAmount).toBe("$42.00")
    expect(mocks.startRefund).not.toHaveBeenCalled()

    flushAnimationFrame()
    expect(captured!.step).toBe("confirm")
    expect(mocks.startRefund).not.toHaveBeenCalled()
  })

  it("runs onConfirmed only when the refund is confirmed", () => {
    const onConfirmed = vi.fn()
    renderProvider()
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$42.00", { onConfirmed })
    })
    expect(onConfirmed).not.toHaveBeenCalled()

    flushAnimationFrame()
    expect(captured!.step).toBe("confirm")
    expect(onConfirmed).not.toHaveBeenCalled()

    act(() => {
      captured!.confirmRefund()
    })
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(captured!.step).toBe("refunding")
  })

  it("startRefund opens confirm + stashes the amount; no dispatch until confirmRefund", () => {
    renderProvider()
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$42.00")
    })
    flushAnimationFrame()
    expect(captured!.step).toBe("confirm")
    expect(captured!.refundAmount).toBe("$42.00")
    expect(mocks.startRefund).not.toHaveBeenCalled()

    act(() => {
      captured!.confirmRefund()
    })
    expect(captured!.step).toBe("refunding")
    expect(mocks.startRefund).toHaveBeenCalledTimes(1)
    expect(mocks.startRefund).toHaveBeenCalledWith("paylink.zk.money/claim#abc", expect.any(Object))
  })

  it("cancelConfirm returns to idle and never dispatches", () => {
    const onConfirmed = vi.fn()
    renderProvider()
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$42.00", { onConfirmed })
    })
    flushAnimationFrame()
    expect(captured!.step).toBe("confirm")

    act(() => {
      captured!.cancelConfirm()
    })
    expect(captured!.step).toBe("idle")
    expect(captured!.refundAmount).toBe("")
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(mocks.startRefund).not.toHaveBeenCalled()
  })

  it("confirmRefund with nothing stashed is a no-op", () => {
    renderProvider()
    act(() => {
      captured!.confirmRefund()
    })
    expect(captured!.step).toBe("idle")
    expect(mocks.startRefund).not.toHaveBeenCalled()
  })

  it("after a cancelled confirm, a fresh startRefund + confirm proceeds", () => {
    renderProvider()
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$1.00")
    })
    flushAnimationFrame()
    act(() => {
      captured!.cancelConfirm()
    })
    // The in-flight latch must not be left set by a cancelled confirm.
    startAndConfirm("paylink.zk.money/claim#def", "$2.00")
    expect(captured!.step).toBe("refunding")
    expect(mocks.startRefund).toHaveBeenCalledTimes(1)
    expect(mocks.startRefund).toHaveBeenCalledWith("paylink.zk.money/claim#def", expect.any(Object))
  })
})

describe("RefundFlowProvider — R10 operationId scoping", () => {
  it("a different-op stage event does NOT change stage/elapsed and does NOT trigger success", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    act(() => {
      mocks.driveStageStart("proving", "send_op_99")
      mocks.driveStageStart("mining", "send_op_99")
    })
    // Foreign op: no stage paint, no success flip.
    expect(captured!.provingStage).toBe("")
    expect(captured!.step).toBe("refunding")
  })

  it("the matching op DOES paint the stage label", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    act(() => {
      mocks.driveStageStart("proving", IDS.operationId)
    })
    expect(captured!.provingStage).toBe("proving")
  })

  it("an event arriving BEFORE ids are minted is ignored (not mis-attributed)", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    // No onIdsMinted yet — refundIdsRef is still null.
    act(() => {
      mocks.driveStageStart("mining", IDS.operationId)
    })
    expect(captured!.step).toBe("refunding")
    expect(captured!.provingStage).toBe("")
  })
})

describe("RefundFlowProvider — cancel", () => {
  it("pre-submit cancel (ids not yet minted) flips the isCancelled predicate and dismisses", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    expect(captured!.step).toBe("refunding")
    // Predicate is false before cancel.
    expect(mocks.refundState.lastOpts!.isCancelled()).toBe(false)

    act(() => {
      captured!.requestCancel()
    })

    // Pre-dispatch: ids null → the hook's cancel() is NOT invoked, but the
    // SDK gate predicate now reports cancelled, and the modal dismissed.
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.refundState.lastOpts!.isCancelled()).toBe(true)
    expect(captured!.step).toBe("idle")
  })

  it("post-submit cancel (ids minted) routes to inFlowCancelRefund.cancel() and dismisses", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    act(() => {
      captured!.requestCancel()
    })

    // aborted-local path: wallet cancel fired, phased emit + writeback issued,
    // onCleaningUp dismissed to idle.
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith(IDS.queueId)
    expect(captured!.step).toBe("idle")
  })

  it("post-submit cancel that races the submit routes to too-late (no terminalize, submitted alert)", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    // The wallet reports the prove already submitted.
    mocks.requestLocalCancel.mockReturnValueOnce({ phase: "too-late" })
    const alertSpy = vi.spyOn(Alert, "alert")

    act(() => {
      captured!.requestCancel()
    })

    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    // too-late → no writeback against the CLAIM_BACK row.
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(alertSpy).toHaveBeenCalledWith(
      "Refund submitted",
      expect.stringContaining("view it in Activity"),
    )
    expect(captured!.step).toBe("idle")
  })

  it("no-active-prove / suspended-no-op cancel is a no-op at the wallet but clears refs so the next refund proceeds", async () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    mocks.requestLocalCancel.mockReturnValueOnce({ phase: "no-active-prove" })
    act(() => {
      captured!.requestCancel()
    })
    // Wallet was consulted; no writeback (defensive no-op branch).
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()

    // The pending refund promise resolves as an abort — provider clears refs
    // and returns to idle so the next refund isn't blocked.
    await resolveRefund({ success: false, error: "AbortError" })
    expect(captured!.step).toBe("idle")

    // Next refund proceeds (in-flight guard cleared).
    startAndConfirm("paylink.zk.money/claim#def")
    expect(mocks.startRefund).toHaveBeenCalledTimes(2)
    expect(captured!.step).toBe("refunding")
  })

  it("a pre-dispatch abort (AbortError after the cancel flag clears) dismisses without alerting", async () => {
    const alertSpy = vi.spyOn(Alert, "alert")
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })
    // The hook terminalizes the pre-dispatch abort (clearing the cancel flag +
    // dismissing), then resolves AbortError. The flag is no longer set, so the
    // result path must recognize AbortError and NOT alert.
    act(() => {
      mocks.refundState.lastOpts!.onPreDispatchAbortTerminalized!()
    })
    await resolveRefund({ success: false, error: "AbortError" })
    expect(captured!.step).toBe("idle")
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it("a second confirmRefund before ids mint is rejected (no duplicate dispatch)", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    // Before onIdsMinted, refundIdsRef is still null; the synchronous
    // refundActiveRef latch must reject the re-entry so no second lifecycle
    // row is minted.
    act(() => {
      captured!.confirmRefund()
    })
    expect(mocks.startRefund).toHaveBeenCalledTimes(1)
  })
})

describe("RefundFlowProvider — failure", () => {
  it("a failure result alerts (with the error message) and resets to idle", async () => {
    const alertSpy = vi.spyOn(Alert, "alert")
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    await resolveRefund({ success: false, error: "This paylink was already claimed." })

    expect(alertSpy).toHaveBeenCalledWith("Refund failed", "This paylink was already claimed.")
    expect(captured!.step).toBe("idle")
  })

  it("a thrown error alerts and resets to idle", async () => {
    const alertSpy = vi.spyOn(Alert, "alert")
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")

    await act(async () => {
      mocks.refundState.reject?.(new Error("boom"))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(alertSpy).toHaveBeenCalledWith("Refund failed", "boom")
    expect(captured!.step).toBe("idle")
  })
})

describe("RefundFlowProvider — in-flight guard", () => {
  it("a second startRefund while one is in flight is rejected (no confirm reopen, single dispatch)", () => {
    renderProvider()
    startAndConfirm("paylink.zk.money/claim#abc")
    act(() => {
      mocks.refundState.lastOpts!.onIdsMinted!(IDS)
    })

    // Second tap while ids are set → rejected by the synchronous guard at the
    // top of startRefund (no confirm reopen; step stays refunding).
    act(() => {
      captured!.startRefund("paylink.zk.money/claim#abc", "$1.00")
    })
    expect(captured!.step).toBe("refunding")
    expect(mocks.startRefund).toHaveBeenCalledTimes(1)
  })
})

describe("RefundFlowProvider — single instance", () => {
  it("provider double-mount warns (does not crash) and both expose a working context", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    render(
      <RefundFlowProvider>
        <RefundFlowProvider>
          <Probe />
        </RefundFlowProvider>
      </RefundFlowProvider>,
    )
    expect(captured).not.toBeNull()
    expect(captured!.step).toBe("idle")
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("mounted more than once"))
    warnSpy.mockRestore()
  })
})

describe("useRefundFlow — guard", () => {
  it("throws when used outside the provider", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => render(<Probe />)).toThrow(/within a RefundFlowProvider/)
    errSpy.mockRestore()
  })
})
