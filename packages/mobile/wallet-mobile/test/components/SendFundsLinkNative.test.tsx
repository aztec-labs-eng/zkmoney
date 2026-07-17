// @vitest-environment jsdom
/**
 * SendFundsLinkNative — cancel-orchestrator wiring tests for the refund
 * branch.
 *
 * The hook-level `useInFlowCancel` state machine (4-branch, double-tap
 * latch, identity-gated retry) is covered by `test/hooks/useInFlowCancel.test.ts`;
 * these tests verify the COMPONENT-layer additions for the SECOND
 * `useInFlowCancel` mount (kind: "paylink-refund"):
 *
 *   - `refundInFlightAttemptRef` Symbol guard fires on Symbol mismatch
 *     after the pre-mint `startTrackingTx` await.
 *   - `handleBack` and `handleRefundCancel` use ids-first branch ordering
 *     during the `"refunding"` step.
 *   - The `refundCancelRequestedRef` predicate threaded into the refund
 *     hook's `isCancelled` callback flips synchronously on the post-
 *     dispatch Cancel / Back tap.
 *   - The `"success"` step is entered synchronously on the post-dispatch
 *     Cancel / Back tap (immediate-dismiss; the wrapper sets it before
 *     calling the hook so the `'no-active-prove'` / `'suspended-no-op'`
 *     paths also land on `"success"` without waiting for the hook to fire
 *     `onCleaningUp`). The previous `"refund-cleaning-up"` intermediate
 *     state is unreachable.
 *   - `onWalletMissing`, `onTooLate`, `onWritebackFailed` callbacks land
 *     in the expected step transitions for the refund flow.
 *   - The create-flow refs and the refund-flow refs are INDEPENDENT —
 *     exercising one cancel surface does not poison the other.
 *
 * Native-bridge surfaces (`NativeSendFundsLinkView`, SwiftUI rendering) are
 * mocked to a single capture-the-props functional component so the test
 * can drive `onBack` / `onRefundCancel` / `onCancelPaylink` etc. directly.
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

// The dev-only short-expiry override branch in `handleSendTap` is `__DEV__`-
// gated (stripped from release). Make `__DEV__` truthy so the test can exercise
// the sentinel → `expirySecondsOverride` mapping that ships only in dev builds.
;(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true

// ─── Module mocks (must be declared before importing the component) ──────

type PaylinkResult = {
  success: boolean
  txHash?: string
  error?: string
  queueId?: string
  paymentLink?: string
  paylinkParams?: unknown
  submittedTrackingFailed?: boolean
}

const mocks = vi.hoisted(() => {
  const cancelPreSubmitByQueueId = vi.fn<(queueId: string) => Promise<void>>(() =>
    Promise.resolve(),
  )
  const emitTerminalState = vi.fn()
  const getCurrentOperationContext = vi.fn(() => undefined as unknown)
  const completeTransaction = vi.fn(() => Promise.resolve())
  const startTrackingTxImpl = vi.fn<(...args: unknown[]) => Promise<string>>(
    async () => "queue-refund-1",
  )
  type ResultFn = (...args: unknown[]) => Promise<PaylinkResult>
  const refundDirectPaylink = vi.fn<ResultFn>(async () => ({
    success: true,
    txHash: "0xrefund",
  }))
  const refundPayment = vi.fn<ResultFn>(async () => ({
    success: true,
    txHash: "0xrefund",
  }))
  const createDirectPaylink = vi.fn<ResultFn>(async () => ({
    success: true,
    paymentLink: "https://paylink.zk.money/claim#test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkDirect", amount: 1000000n },
  }))
  const createEmailPaylink = vi.fn<ResultFn>(async () => ({
    success: true,
    paymentLink: "https://paylink.zk.money/claim#test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkEmail", amount: 1000000n },
  }))
  // Identity-stable across renders, mirroring the real `useState`-backed
  // `paylinkService`.
  const paylinkServiceStub = { _stub: "paylinkService" }
  const requestLocalCancel = vi.fn<
    () => {
      phase: "aborted-local" | "too-late" | "no-active-prove" | "suspended-no-op"
    }
  >(() => ({ phase: "aborted-local" }))
  // Captures the most recent NativeSendFundsLinkView props so tests can fire
  // child callbacks (`onBack`, `onCancelPaylink`, etc.) directly.
  const lastViewProps: { current: Record<string, unknown> | null } = { current: null }
  // Capture proving listeners so a test can drive a stage-start event for a
  // chosen operationId (the create instance's operationId gate) and emit
  // `operation-context-change` to drive `useInFlowCancel`'s BB-drain seam.
  const provingListeners = new Map<string, Set<(p: unknown) => void>>()
  const on = vi.fn((event: string, fn: (p: unknown) => void) => {
    if (!provingListeners.has(event)) provingListeners.set(event, new Set())
    provingListeners.get(event)!.add(fn)
  })
  const off = vi.fn((event: string, fn: (p: unknown) => void) => {
    provingListeners.get(event)?.delete(fn)
  })
  const emitProving = (event: string, payload: unknown) => {
    provingListeners.get(event)?.forEach((fn) => fn(payload))
  }
  return {
    cancelPreSubmitByQueueId,
    emitTerminalState,
    getCurrentOperationContext,
    completeTransaction,
    startTrackingTxImpl,
    refundDirectPaylink,
    refundPayment,
    createDirectPaylink,
    createEmailPaylink,
    paylinkServiceStub,
    requestLocalCancel,
    showErrorModal: vi.fn(),
    lastViewProps,
    provingListeners,
    on,
    off,
    emitProving,
  }
})

vi.mock("@obsidion/proving-progress", () => ({
  ProvingStage: { Mining: "Mining" },
  provingProgress: {
    emitTerminalState: mocks.emitTerminalState,
    getCurrentOperationContext: mocks.getCurrentOperationContext,
    on: mocks.on,
    off: mocks.off,
  },
}))

vi.mock("@obsidion/front-core", () => ({
  TxLifecycleService: {
    getInstance: () => ({
      startTrackingTx: mocks.startTrackingTxImpl,
      completeTransaction: mocks.completeTransaction,
      cancelPreSubmitByQueueId: mocks.cancelPreSubmitByQueueId,
    }),
  },
  usePaylinkEmail: () => ({
    createEmailPaylink: mocks.createEmailPaylink,
    refundPayment: mocks.refundPayment,
    paylinkService: mocks.paylinkServiceStub,
  }),
  usePaylink: () => ({
    createDirectPaylink: mocks.createDirectPaylink,
    refundPaylink: mocks.refundDirectPaylink,
  }),
  useAssetContext: () => ({
    assets: [{ symbol: "BOLD", decimals: 6, address: "0xBOLD", price: 1 }],
  }),
  useAztecContext: () => ({
    obsidionWallet: { requestLocalCancel: mocks.requestLocalCancel },
  }),
}))

vi.mock("@obsidion/sdk", () => ({
  PaylinkActionEnum: { PAY: "Pay", CLAIM_BACK: "Claim Back" },
  QueueStatus: {
    CANCELLED: "cancelled",
    FAILED: "failed",
    SUCCESS: "success",
    PENDING: "pending",
  },
  nextOperationId: (kind: string) => `${kind}_op_1`,
  // `lazyStart.ts` calls this at module-eval (LAZY_TIMING_BENCH); keep it inert.
  readTimingBenchFlag: () => false,
  makeAbortError: () => {
    const e = new Error("AbortError")
    e.name = "AbortError"
    return e
  },
}))

vi.mock("expo-clipboard", () => ({
  setStringAsync: vi.fn(async () => undefined),
}))

vi.mock("../../src/profile/useUserProfile", () => ({
  useCurrentWalletIdentity: () => ({ tag: "alice", name: "Alice", handle: "@alice" }),
}))

// Mock `../config` so the test doesn't load the real module (which runs
// release-guard side effects + pulls expo-device/expo-constants/@obsidion/sdk
// at import). Only the dev-only short-expiry constant is needed here. The
// factory is hoisted above any top-level const, so the value is inlined.
vi.mock("../../src/config", () => ({ PAYLINK_TEST_EXPIRY_SECONDS: 300 }))
const PAYLINK_TEST_EXPIRY_SECONDS = 300

vi.mock("../../src/errors/errorModal", () => ({
  showErrorModal: mocks.showErrorModal,
}))

vi.mock("../../modules/native-ui", () => ({
  NativeSendFundsLinkView: (props: Record<string, unknown>) => {
    mocks.lastViewProps.current = props
    return null
  },
}))

import { SendFundsLinkNative } from "../../src/components/SendFundsLinkNative"

// ─── Helpers ──────────────────────────────────────────────────────────────

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

// Longer microtask drain for the create chain (startTrackingTx await →
// create dispatch → clipboard → terminal).
async function flushAll(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

function getProps(): Record<string, unknown> {
  const p = mocks.lastViewProps.current
  if (!p) throw new Error("NativeSendFundsLinkView has not been rendered yet")
  return p
}

interface PaylinkDraftNativeEvent {
  amount: string
  note: string
  expirationDays: number
  protectionEnabled: boolean
  validationType: string
  validationValue: string
}

type DraftHandler = (e: { nativeEvent: PaylinkDraftNativeEvent }) => void

function draftEvent(
  overrides?: Partial<PaylinkDraftNativeEvent>,
): { nativeEvent: PaylinkDraftNativeEvent } {
  return {
    nativeEvent: {
      amount: "10",
      note: "gm",
      expirationDays: 7,
      protectionEnabled: false,
      validationType: "",
      validationValue: "",
      ...overrides,
    },
  }
}

// Install create mocks that honor the lazy-start seam contract the front-core
// hooks implement: fire `onRowPersisted` (row-persist boundary), await
// `confirmGate` (pre-resolved on the eager path, so the create proceeds
// immediately), observing `isCancelled` at both pre- and post-gate boundaries
// (writing the CANCELLED row + firing `onPreDispatchAbortTerminalized` like
// the real hooks).
function installGateHonoringCreates(): void {
  const make =
    (link: string, paylinkType: string) =>
    async (...args: unknown[]): Promise<PaylinkResult> => {
      const ids = args[0] as { queueId: string; operationId: string }
      // The create hooks take `(ids, …, opts, expirySecondsOverride?)` — the
      // trailing `expirySecondsOverride` means `opts` is no longer the last
      // positional arg, so locate the lazy-start seam object by shape rather
      // than by position.
      const opts = args.find(
        (a): a is {
          confirmGate?: Promise<unknown>
          isCancelled?: () => boolean
          onRowPersisted?: () => void
          onPreDispatchAbortTerminalized?: () => void
        } =>
          typeof a === "object" &&
          a !== null &&
          ("confirmGate" in a ||
            "isCancelled" in a ||
            "onRowPersisted" in a ||
            "onPreDispatchAbortTerminalized" in a),
      )
      const tripCancel = (): PaylinkResult | null => {
        if (opts?.isCancelled?.()) {
          mocks.completeTransaction(
            ids.queueId,
            "cancelled",
            undefined,
            "Cancelled by user before submit",
          )
          opts?.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId: ids.queueId }
        }
        return null
      }
      opts?.onRowPersisted?.()
      const preCancel = tripCancel()
      if (preCancel) return preCancel
      if (opts?.confirmGate) {
        try {
          await opts.confirmGate
        } catch {
          return { success: false, error: "AbortError" }
        }
      }
      const postCancel = tripCancel()
      if (postCancel) return postCancel
      return {
        success: true,
        paymentLink: link,
        txHash: "0xcreate",
        queueId: ids.queueId,
        paylinkParams: { paylinkType, amount: 1000000n },
      }
    }
  mocks.createDirectPaylink.mockImplementation(make("claim.zk.money/direct", "paylinkDirect"))
  mocks.createEmailPaylink.mockImplementation(make("claim.zk.money/email", "paylinkEmail"))
}

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
} {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const directSuccess = (queueId: string): PaylinkResult => ({
  success: true,
  paymentLink: "claim.zk.money/direct",
  txHash: "0xcreate",
  queueId,
  paylinkParams: { paylinkType: "paylinkDirect", amount: 1000000n },
})

// Drive the create flow to the success screen so `paylinkParamsRef` is
// populated and the refund CTA is actionable. Tests that exercise the
// refund path use this as setup. `expirationDays` defaults to a normal day
// value; pass `0` to send the dev-only short-expiry sentinel.
async function driveToSuccess(expirationDays = 7): Promise<void> {
  await act(async () => {
    ;(
      getProps().onSendTap as (e: {
        nativeEvent: {
          amount: string
          expirationDays: number
          protectionEnabled: boolean
          validationType: string
          validationValue: string
        }
      }) => void
    )({
      nativeEvent: {
        amount: "10",
        expirationDays,
        protectionEnabled: false,
        validationType: "",
        validationValue: "",
      },
    })
  })
  await flushMicrotasks()
}

beforeEach(() => {
  mocks.cancelPreSubmitByQueueId.mockReset().mockImplementation(() => Promise.resolve())
  mocks.showErrorModal.mockReset()
  mocks.emitTerminalState.mockReset()
  mocks.getCurrentOperationContext.mockReset().mockReturnValue(undefined)
  mocks.completeTransaction.mockReset().mockImplementation(() => Promise.resolve())
  mocks.startTrackingTxImpl
    .mockReset()
    .mockImplementation(async (action: unknown) =>
      action === "Claim Back" ? "queue-refund-1" : "queue-create-1",
    )
  mocks.refundDirectPaylink
    .mockReset()
    .mockImplementation(async () => ({ success: true, txHash: "0xrefund" }))
  mocks.refundPayment
    .mockReset()
    .mockImplementation(async () => ({ success: true, txHash: "0xrefund" }))
  mocks.createDirectPaylink.mockReset().mockImplementation(async () => ({
    success: true,
    paymentLink: "https://paylink.zk.money/claim#test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkDirect", amount: 1000000n },
  }))
  mocks.createEmailPaylink.mockReset().mockImplementation(async () => ({
    success: true,
    paymentLink: "https://paylink.zk.money/claim#test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkEmail", amount: 1000000n },
  }))
  mocks.requestLocalCancel.mockReset().mockImplementation(() => ({ phase: "aborted-local" }))
  mocks.lastViewProps.current = null
  mocks.provingListeners.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

// ─── Tests ────────────────────────────────────────────────────────────────

describe("SendFundsLinkNative — cancel-orchestrator wiring (refund)", () => {
  it("happy-path refund cancel: onCancelPaylink → 'refunding' with Cancel button → onRefundCancel → 'success' (immediate-dismiss) → emit + writeback", async () => {
    // Block refundDirectPaylink so the refunding window stays open until
    // the test resolves it. The hook is responsible for writing CANCELLED.
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    // Keep getCurrentOperationContext truthy so the sync-flush inside
    // cancel() does NOT fire the immediate-clear path — we want the
    // standard 'aborted-local' flow where the wrapper sets step to
    // "success" and the hook's onCleaningUp also sets "success"
    // (idempotent).
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })

    const onBack = vi.fn()
    const onDone = vi.fn()
    render(<SendFundsLinkNative visible={true} onBack={onBack} onDone={onDone} />)
    await flushMicrotasks()
    await driveToSuccess()
    expect(getProps().step).toBe("success")

    // Trigger handleCancelPaylink — Symbol minted, startTrackingTx mints
    // queueId, refundDirectPaylink dispatched (and pending). Step
    // transitions to "refunding" synchronously.
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")
    expect(mocks.startTrackingTxImpl).toHaveBeenCalledWith(
      "Claim Back",
      expect.any(Number),
      expect.any(Object),
    )
    expect(mocks.refundDirectPaylink).toHaveBeenCalledTimes(1)

    // Tap the dedicated Cancel button → ids-first path. The hook's
    // `requestLocalCancel` is invoked and returns 'aborted-local'; the
    // wrapper synchronously sets step to "success" (immediate-dismiss),
    // and the hook's onCleaningUp also sets "success" (idempotent).
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("success")

    // Hook fired its phased emit + writeback.
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "cancelled-local",
        kind: "paylink-refund",
        phase: "pre-submit",
      }),
    )
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("queue-refund-1")

    // Resolve the lingering refund promise to clean up the test environment.
    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })

  it("pre-mint cancel: handleRefundCancel during startTrackingTx await → refundInFlightAttemptRef invalidated → no refund dispatch", async () => {
    // First drive create-flow to success normally, THEN swap in the
    // blocking startTrackingTx for the refund-flow attempt only.
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess()

    // Block the next startTrackingTx (the one the refund handler awaits)
    // so the Symbol is set but ids are not yet stored.
    let resolveMint: ((id: string) => void) | undefined
    mocks.startTrackingTxImpl.mockImplementation(
      () =>
        new Promise((res) => {
          resolveMint = res
        }),
    )

    // Trigger handleCancelPaylink; startTrackingTx is pending (this is
    // the second call — the first was the create-flow's tracker mint).
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")
    expect(mocks.startTrackingTxImpl).toHaveBeenLastCalledWith(
      "Claim Back",
      expect.any(Number),
      expect.any(Object),
    )
    expect(mocks.refundDirectPaylink).not.toHaveBeenCalled()

    // Tap Cancel during the pre-mint await window. The hook is NOT
    // invoked; the component invalidates the captured Symbol and resets
    // to "success".
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(getProps().step).toBe("success")

    // When startTrackingTx finally resolves, the handler's post-await
    // Symbol check fires; the handler closes the orphan queue entry with
    // QueueStatus.CANCELLED and does NOT dispatch the SDK.
    await act(async () => {
      resolveMint?.("queue-refund-1")
    })
    await flushMicrotasks()
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-refund-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
    expect(mocks.refundDirectPaylink).not.toHaveBeenCalled()
  })

  it("'too-late' branch: refund cancel when wallet is past submitStarted → onTooLate + onDone (no writeback)", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    mocks.requestLocalCancel.mockReturnValue({ phase: "too-late" })

    const onDone = vi.fn()
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushMicrotasks()
    await driveToSuccess()
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")

    // Cancel triggers requestLocalCancel → 'too-late' → onTooLate alert
    // + onDone. The wrapper synchronously sets step to "success"
    // (immediate-dismiss; the ids-first branch is unconditional), but the
    // hook's `onTooLate` then dismisses via onDone() so the user sees
    // the activity row instead of the success screen.
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })

  it("'no-active-prove' branch: hook short-circuits (no emit, no writeback) but wrapper still transitions UI to 'success' (immediate-dismiss); AbortError result then terminalizes the stranded row AND unblocks a second refund attempt", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementationOnce(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })

    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess()
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")

    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    // Wrapper-level setLinkStep("success") covers this path: with the
    // hook short-circuited, only the wrapper moves
    // the UI back. Without this, step would be stranded on "refunding".
    expect(getProps().step).toBe("success")
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()

    // Resolve refund with AbortError. Pre-fix, the AbortError branch
    // returned without cleaning up — refs stayed
    // stuck because neither onCleaningUp nor onPreDispatchAbortTerminalized
    // fired in the no-active path. Post-fix, the helper terminalizes the
    // synth row and clears the four refund refs.
    await act(async () => {
      resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    })
    await flushMicrotasks()

    // The stranded synth row was terminalized as CANCELLED.
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-refund-1",
      expect.anything(),
      undefined,
      "Cancelled by user before submit",
    )

    // Critical regression guard: a SECOND "Cancel paylink" tap must not
    // be blocked by stranded refs. Re-stub the refund mock for the
    // follow-up attempt.
    mocks.startTrackingTxImpl.mockImplementationOnce(async () => "queue-refund-2")
    mocks.refundDirectPaylink.mockImplementationOnce(async () => ({
      success: true,
      txHash: "0xrefund-2",
      queueId: "queue-refund-2",
    }))

    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()

    expect(mocks.refundDirectPaylink).toHaveBeenCalledTimes(2)
  })

  it("handleBack during refunding behaves like handleRefundCancel (ids-first ordering)", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })

    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess()
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")
    expect(mocks.refundDirectPaylink).toHaveBeenCalledTimes(1)

    // Tap OS/nav Back. Same body as the Cancel button — delegates to the
    // refund hook's cancel() and synchronously sets step to "success"
    // (immediate-dismiss).
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("success")
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "cancelled-local",
        kind: "paylink-refund",
      }),
    )

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })

  it("double-tap on refund Cancel after dismiss: second tap is swallowed by the wrapper's linkStep guard (no extra requestLocalCancel)", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    mocks.cancelPreSubmitByQueueId.mockImplementation(() => new Promise(() => undefined))
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })

    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess()
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()

    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    // After immediate-dismiss, step is "success" (not "refund-cleaning-up").
    expect(getProps().step).toBe("success")
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)

    // Second tap of onRefundCancel: handleRefundCancel's `linkStep !==
    // "refunding"` guard returns early, so no second requestLocalCancel.
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("success")

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })

  it("refund happy path (no cancel): step → 'refunding' → onDone on success", async () => {
    const onDone = vi.fn()
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushMicrotasks()
    await driveToSuccess()
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(mocks.refundDirectPaylink).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
  })

  it("a foreign-operationId stage-start does NOT repaint the create instance's provingStage (operationId gate)", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    // Drive to the post-create success screen. On success the create
    // operationId ref is cleared, so a later from-history refund's stage
    // events (a different operationId, owned by the shared RefundFlowProvider)
    // must NOT repaint this open success screen.
    await driveToSuccess()
    expect(getProps().step).toBe("success")
    expect(getProps().provingStage).toBe("")

    // Emit a stage-start for an unrelated refund operation.
    await act(async () => {
      mocks.emitProving("stage-start", {
        stage: "proving",
        startTime: Date.now(),
        operationId: "paylink-refund_op_99",
      })
    })

    // The foreign op is gated out — the success screen's stage label is
    // unchanged (no repaint).
    expect(getProps().provingStage).toBe("")
    expect(getProps().step).toBe("success")
  })

  it("create cancel and refund cancel are INDEPENDENT — exercising create cancel during 'sending' does not touch refund refs", async () => {
    // Block the create dispatch so we stay in "sending".
    let resolveCreate: ((r: PaylinkResult) => void) | undefined
    mocks.createDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveCreate = res
        }),
    )

    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()

    // Drive into "sending" without resolving.
    await act(async () => {
      ;(
        getProps().onSendTap as (e: {
          nativeEvent: {
            amount: string
            expirationDays: number
            protectionEnabled: boolean
            validationType: string
            validationValue: string
          }
        }) => void
      )({
        nativeEvent: {
          amount: "10",
          expirationDays: 7,
          protectionEnabled: false,
          validationType: "",
          validationValue: "",
        },
      })
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("sending")
    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)

    // Tap Back → create-flow cancel routes through `inFlowCancel` (kind:
    // "paylink-create"). The refund hook is NOT touched.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    await flushMicrotasks()
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    // emit kind is paylink-create, not paylink-refund.
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "cancelled-local",
        kind: "paylink-create",
      }),
    )
    // No refund-flow side effects: writeback hit queue-create-1, not refund.
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("queue-create-1")
    expect(mocks.refundDirectPaylink).not.toHaveBeenCalled()
    // The create-flow release effect releases "cleaning-up" → "amount"
    // when `getCurrentOperationContext()` is undefined (the mocked default
    // in this test environment). The key independence assertion is that
    // emit + writeback fired with paylink-create kind, NOT paylink-refund.
    expect(getProps().step).toBe("amount")

    resolveCreate?.({ success: false, error: "AbortError", queueId: "queue-create-1" })
    await flushMicrotasks()
  })
})

// post-create refund observable behavior
//
// These pin the post-create refund's OBSERVABLE behavior (step transitions,
// dispatch-happened, onDone-on-success, in-flow Cancel returns to "success"),
// independent of which layer mints the queue id or dispatches the SDK. They are
// written to survive a future delegation of the orchestration to a shared
// refund hook: a refactor that keeps the same observable post-create refund UX
// must keep these green.
describe("SendFundsLinkNative — post-create refund characterization", () => {
  it("Cancel paylink on the success screen runs the refund: 'success' → 'refunding' → onDone on terminal success", async () => {
    const onDone = vi.fn()
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushMicrotasks()
    await driveToSuccess()
    expect(getProps().step).toBe("success")

    // Tap "Cancel paylink": the refund runs and, on terminal success,
    // dismisses via onDone. No in-flow Cancel here, so the cancel router is
    // never consulted.
    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()

    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
  })

  it("in-flow Cancel during the refund prove returns to 'success' (immediate-dismiss) and terminalizes the row", async () => {
    // Hold the refund open so the in-flow Cancel window stays available.
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })

    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess()

    await act(async () => {
      ;(getProps().onCancelPaylink as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("refunding")

    // In-flow Cancel: synchronous immediate-dismiss back to "success", and the
    // pre-submit cancel-router terminalizes the refund's own queue row.
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(getProps().step).toBe("success")
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("queue-refund-1")

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })
})

describe("SendFundsLinkNative — dev-only short-expiry override", () => {
  // `createDirectPaylink(ids, amount, expirationDays, asset, opts, override)`
  // — the override is the trailing 6th positional arg.
  const OVERRIDE_ARG_INDEX = 5

  it("offers the test option in dev builds via showTestExpiryOption", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    // `__DEV__` is forced truthy at the top of this file.
    expect(getProps().showTestExpiryOption).toBe(true)
  })

  it("forwards expirySecondsOverride when the test sentinel (expirationDays=0) is sent", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess(0)

    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)
    const args = mocks.createDirectPaylink.mock.calls[0]
    expect(args[OVERRIDE_ARG_INDEX]).toBe(PAYLINK_TEST_EXPIRY_SECONDS)
  })

  it("passes no override for a normal day value (production payload unchanged)", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await driveToSuccess(7)

    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)
    const args = mocks.createDirectPaylink.mock.calls[0]
    expect(args[OVERRIDE_ARG_INDEX]).toBeUndefined()
  })
})

describe("SendFundsLinkNative — unified create runner (eager create/cancel)", () => {
  beforeEach(() => {
    installGateHonoringCreates()
  })

  it("'Create link' tap starts the runner eagerly and reaches success", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("success")
    expect(getProps().paylinkUrl).toBe("claim.zk.money/direct")
  })

  it("eager double-tap before startTrackingTx resolves mints only one queueId (canStartEager boolean guard)", async () => {
    let resolveMint: ((id: string) => void) | undefined
    mocks.startTrackingTxImpl.mockImplementation(
      () =>
        new Promise<string>((res) => {
          resolveMint = res
        }),
    )
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("sending")
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    // The second tap is swallowed by the synchronous boolean before it can mint.
    expect(mocks.startTrackingTxImpl).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveMint?.("queue-create-1")
    })
    await flushAll()
    expect(getProps().step).toBe("success")
  })

  it("in-flight cancel (pre-mint window): Back before startTrackingTx resolves → synchronous 'amount', runner bails, one CANCELLED, no requestLocalCancel", async () => {
    let resolveMint: ((id: string) => void) | undefined
    mocks.startTrackingTxImpl.mockImplementation(
      () =>
        new Promise<string>((res) => {
          resolveMint = res
        }),
    )
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("sending")

    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(getProps().step).toBe("amount")
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()

    await act(async () => {
      resolveMint?.("queue-create-1")
    })
    await flushAll()
    expect(mocks.createDirectPaylink).not.toHaveBeenCalled()
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
  })

  it("in-flight cancel (pre-prove-scope/no-active-prove): Back → synchronous 'amount', onPreDispatchAbortTerminalized writes one CANCELLED and recovers canStartEager", async () => {
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })
    const hold = deferred()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      const opts = args[args.length - 2] as {
        confirmGate?: Promise<unknown>
        isCancelled?: () => boolean
        onRowPersisted?: () => void
        onPreDispatchAbortTerminalized?: () => void
      }
      opts?.onRowPersisted?.()
      try {
        await opts.confirmGate
      } catch {
        return { success: false, error: "AbortError" }
      }
      await hold.promise
      if (opts?.isCancelled?.()) {
        mocks.completeTransaction(
          ids.queueId,
          "cancelled",
          undefined,
          "Cancelled by user before submit",
        )
        opts?.onPreDispatchAbortTerminalized?.()
        return { success: false, error: "AbortError", queueId: ids.queueId }
      }
      return directSuccess(ids.queueId)
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("sending")

    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(getProps().step).toBe("amount")
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()

    await act(async () => {
      hold.resolve()
    })
    await flushAll()
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      "Cancelled by user before submit",
    )

    // canStartEager recovered: a fresh eager Confirm dispatches a new create.
    mocks.startTrackingTxImpl.mockImplementationOnce(async () => "queue-create-2")
    mocks.createDirectPaylink.mockImplementationOnce(async () => directSuccess("queue-create-2"))
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("success")
  })

  it("in-flight cancel (registered-prove-scope): Back → inFlowCancel aborts, writeback fires, synchronous 'amount', recovers", async () => {
    const hold = deferred()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      const opts = args[args.length - 2] as {
        confirmGate?: Promise<unknown>
        onRowPersisted?: () => void
      }
      opts?.onRowPersisted?.()
      try {
        await opts.confirmGate
      } catch {
        return { success: false, error: "AbortError" }
      }
      await hold.promise
      // Aborted prove — the cancel orchestrator owns the terminalize.
      return { success: false, error: "AbortError", queueId: ids.queueId }
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("sending")

    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(getProps().step).toBe("amount")
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({ state: "cancelled-local", kind: "paylink-create" }),
    )
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("queue-create-1")

    await act(async () => {
      hold.resolve()
    })
    await flushAll()

    mocks.startTrackingTxImpl.mockImplementationOnce(async () => "queue-create-2")
    mocks.createDirectPaylink.mockImplementationOnce(async () => directSuccess("queue-create-2"))
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("success")
  })

  it("drain-guard: a second Create during the BB-drain window is blocked by canStartEager; after onAbortDrained it is allowed", async () => {
    // Truthy operation-context defers onAbortDrained so the drain guard
    // (confirmContextRef) stays held.
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })
    const hold = deferred()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      const opts = args[args.length - 2] as {
        confirmGate?: Promise<unknown>
        onRowPersisted?: () => void
      }
      opts?.onRowPersisted?.()
      try {
        await opts.confirmGate
      } catch {
        return { success: false, error: "AbortError" }
      }
      await hold.promise
      return { success: false, error: "AbortError", queueId: ids.queueId }
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)

    // Second Create during the drain window is blocked (held confirmContextRef).
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(1)

    // BB drains → onAbortDrained clears refs → a fresh Create is allowed.
    mocks.startTrackingTxImpl.mockImplementationOnce(async () => "queue-create-2")
    mocks.createDirectPaylink.mockImplementationOnce(async () => directSuccess("queue-create-2"))
    await act(async () => {
      mocks.emitProving("operation-context-change", { context: undefined })
    })
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(mocks.createDirectPaylink).toHaveBeenCalledTimes(2)

    await act(async () => {
      hold.resolve()
    })
    await flushAll()
  })

  it("too-late cancel (success): Back gets no-active-prove but the tx submits → success processed unconditionally, no spurious CANCELLED", async () => {
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })
    const hold = deferred()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      const opts = args[args.length - 2] as {
        confirmGate?: Promise<unknown>
        onRowPersisted?: () => void
      }
      opts?.onRowPersisted?.()
      try {
        await opts.confirmGate
      } catch {
        return { success: false, error: "AbortError" }
      }
      await hold.promise
      // tx submitted despite the cancel attempt — success regardless of the token.
      return directSuccess(ids.queueId)
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(getProps().step).toBe("amount")

    await act(async () => {
      hold.resolve()
    })
    await flushAll()
    expect(getProps().step).toBe("success")
    expect(getProps().paylinkUrl).toBe("claim.zk.money/direct")
    expect(mocks.completeTransaction).not.toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
  })

  it("post-submit failure (live, on-chain evidence): submittedTrackingFailed → alert + onDone, no spurious CANCELLED", async () => {
    const onDone = vi.fn()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      return {
        success: false,
        submittedTrackingFailed: true,
        error: "Submitted; tracking failed",
        txHash: "0x",
        queueId: ids.queueId,
      }
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.completeTransaction).not.toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
  })

  it("post-submit failure (too-late-cancelled): submittedTrackingFailed still routes through the on-chain-evidence branch → onDone", async () => {
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })
    const onDone = vi.fn()
    const hold = deferred()
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      const opts = args[args.length - 2] as {
        confirmGate?: Promise<unknown>
        onRowPersisted?: () => void
      }
      opts?.onRowPersisted?.()
      try {
        await opts.confirmGate
      } catch {
        return { success: false, error: "AbortError" }
      }
      await hold.promise
      return {
        success: false,
        submittedTrackingFailed: true,
        error: "Submitted; tracking failed",
        txHash: "0x",
        queueId: ids.queueId,
      }
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    await act(async () => {
      hold.resolve()
    })
    await flushAll()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.completeTransaction).not.toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
  })

  it("generic failure on a live run surfaces the unified error modal and returns to 'amount'", async () => {
    mocks.createDirectPaylink.mockImplementation(async () => ({
      success: false,
      error: "commitment failed",
    }))
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftEvent())
    })
    await flushAll()
    expect(getProps().step).toBe("amount")
    // Create failures route to the unified error modal; the inline slot stays
    // reserved for pre-dispatch validation messages.
    expect(getProps().errorMessage).toBe("")
    expect(mocks.showErrorModal).toHaveBeenCalledTimes(1)
    expect(mocks.showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ detail: "commitment failed", context: "paylink:create" }),
    )
  })

  it("stale generic failure does not clobber a fresh attempt's success UI (token-gated error write)", async () => {
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })
    let n = 0
    mocks.startTrackingTxImpl.mockImplementation(async (action: unknown) =>
      action === "Claim Back" ? "queue-refund-1" : `queue-create-${++n}`,
    )
    const holdA = deferred()
    let call = 0
    mocks.createDirectPaylink.mockImplementation(async (...args: unknown[]) => {
      const ids = args[0] as { queueId: string }
      call++
      if (call === 1) {
        // Run A parks pre-row, delayed so its generic failure resolves AFTER
        // the fresh attempt B has settled to success.
        await holdA.promise
        return { success: false, error: "commitment failed" }
      }
      return directSuccess(ids.queueId)
    })
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()

    const draftA = draftEvent({ amount: "10" })
    const draftB = draftEvent({ amount: "20" })
    // Start A, then Back-cancel it while its create is parked — invalidates
    // A's token. The parked run holds the drain guard until it settles.
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftA)
    })
    await flushAll()
    expect(getProps().step).toBe("sending")
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    await flushAll()
    expect(getProps().step).toBe("amount")

    // A's stale generic failure lands with a mismatched token — no error UI
    // write, and the guard clears so a fresh attempt can start.
    await act(async () => {
      holdA.resolve()
    })
    await flushAll()
    expect(getProps().step).toBe("amount")
    expect(getProps().errorMessage).toBe("")
    expect(mocks.showErrorModal).not.toHaveBeenCalled()

    // Fresh attempt B settles to success.
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(draftB)
    })
    await flushAll()
    expect(getProps().step).toBe("success")
    expect(getProps().paylinkUrl).toBe("claim.zk.money/direct")
  })

  it("X/Twitter create stays unsupported: mints a queueId, writes the CANCELLED row, surfaces 'not yet supported', never dispatches a create", async () => {
    render(<SendFundsLinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushAll()
    const xDraft = draftEvent({
      protectionEnabled: true,
      validationType: "x",
      validationValue: "@handle",
    })

    // The unsupported branch mints + cancels + surfaces the message.
    await act(async () => {
      ;(getProps().onSendTap as DraftHandler)(xDraft)
    })
    await flushAll()
    expect(mocks.createDirectPaylink).not.toHaveBeenCalled()
    expect(mocks.startTrackingTxImpl).toHaveBeenCalledWith(
      "Pay",
      expect.any(Number),
      expect.any(Object),
    )
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-create-1",
      "cancelled",
      undefined,
      "Cancelled — unsupported protection type",
    )
    expect(getProps().step).toBe("amount")
    expect(getProps().errorMessage).toBe("x protection not yet supported")
  })
})
