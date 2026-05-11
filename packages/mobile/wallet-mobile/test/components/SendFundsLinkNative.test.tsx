// @vitest-environment jsdom
/**
 * SendFundsLinkNative — U6 cancel-orchestrator wiring tests for the refund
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
 *   - The `"refund-cleaning-up"` step is entered synchronously on the
 *     post-dispatch Cancel / Back tap (not deferred to `onCleaningUp`).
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
    paymentLink: "claim.zk.money/test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkDirect", amount: 1000000n },
  }))
  const createEmailPaylink = vi.fn<ResultFn>(async () => ({
    success: true,
    paymentLink: "claim.zk.money/test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkEmail", amount: 1000000n },
  }))
  const scheduleEmailNotificationOnSuccess = vi.fn()
  const requestLocalCancel = vi.fn<
    () => {
      phase: "aborted-local" | "too-late" | "no-active-prove" | "suspended-no-op"
    }
  >(() => ({ phase: "aborted-local" }))
  // Captures the most recent NativeSendFundsLinkView props so tests can fire
  // child callbacks (`onBack`, `onCancelPaylink`, etc.) directly.
  const lastViewProps: { current: Record<string, unknown> | null } = { current: null }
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
    scheduleEmailNotificationOnSuccess,
    requestLocalCancel,
    lastViewProps,
  }
})

vi.mock("@obsidion/proving-progress", () => ({
  ProvingStage: { Mining: "Mining" },
  provingProgress: {
    emitTerminalState: mocks.emitTerminalState,
    getCurrentOperationContext: mocks.getCurrentOperationContext,
    on: () => undefined,
    off: () => undefined,
  },
}))

vi.mock("@obsidion/front-core", () => ({
  TransactionService: {
    getInstance: () => ({
      startTrackingTx: mocks.startTrackingTxImpl,
      completeTransaction: mocks.completeTransaction,
    }),
  },
  TxLifecycleService: {
    getInstance: () => ({
      cancelPreSubmitByQueueId: mocks.cancelPreSubmitByQueueId,
    }),
  },
  usePaylinkEmail: () => ({
    createEmailPaylink: mocks.createEmailPaylink,
    refundPayment: mocks.refundPayment,
    scheduleEmailNotificationOnSuccess: mocks.scheduleEmailNotificationOnSuccess,
    paylinkService: { _stub: "paylinkService" },
  }),
  usePaylink: () => ({
    createDirectPaylink: mocks.createDirectPaylink,
    refundPaylink: mocks.refundDirectPaylink,
  }),
  useAssetContext: () => ({
    assets: [{ symbol: "USDC", decimals: 6, address: "0xUSDC", price: 1 }],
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
}))

vi.mock("expo-clipboard", () => ({
  setStringAsync: vi.fn(async () => undefined),
}))

vi.mock("../../src/profile/useSenderIdentity", () => ({
  useSenderIdentity: () => ({ name: "Alice", handle: "@alice" }),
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

function getProps(): Record<string, unknown> {
  const p = mocks.lastViewProps.current
  if (!p) throw new Error("NativeSendFundsLinkView has not been rendered yet")
  return p
}

// Drive the create flow to the success screen so `paylinkParamsRef` is
// populated and the refund CTA is actionable. Tests that exercise the
// refund path use this as setup.
async function driveToSuccess(): Promise<void> {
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
}

beforeEach(() => {
  mocks.cancelPreSubmitByQueueId.mockReset().mockImplementation(() => Promise.resolve())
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
    paymentLink: "claim.zk.money/test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkDirect", amount: 1000000n },
  }))
  mocks.createEmailPaylink.mockReset().mockImplementation(async () => ({
    success: true,
    paymentLink: "claim.zk.money/test",
    txHash: "0xcreate",
    queueId: "queue-create-1",
    paylinkParams: { paylinkType: "paylinkEmail", amount: 1000000n },
  }))
  mocks.scheduleEmailNotificationOnSuccess.mockReset()
  mocks.requestLocalCancel.mockReset().mockImplementation(() => ({ phase: "aborted-local" }))
  mocks.lastViewProps.current = null
})

afterEach(() => {
  vi.useRealTimers()
})

// ─── Tests ────────────────────────────────────────────────────────────────

describe("SendFundsLinkNative — U6 cancel-orchestrator wiring (refund)", () => {
  it("happy-path refund cancel: onCancelPaylink → 'refunding' with Cancel button → onRefundCancel → 'refund-cleaning-up' → emit + writeback", async () => {
    // Block refundDirectPaylink so the refunding window stays open until
    // the test resolves it. The hook is responsible for writing CANCELLED.
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    // Mirror production: wallet IS in scope when handleRefundCancel fires.
    // Otherwise the release effect's initial `context === undefined` check
    // would pass in test env and fire release immediately on step change
    // (after MUST-FIX 1 cleared refundAwaitingPreDispatchAbortRef in
    // onCleaningUp). Returning a defined context keeps the effect waiting.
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
    // component transitions to "refund-cleaning-up" SYNCHRONOUSLY.
    await act(async () => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("refund-cleaning-up")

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
    // + onDone. The component already flipped step to "refund-cleaning-up"
    // synchronously (the ids-first branch is unconditional), but the
    // hook then fires onTooLate and the component's onTooLate callback
    // dismisses via onDone().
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

  it("'no-active-prove' branch: hook short-circuits (no emit, no writeback) but UI still transitions to refund-cleaning-up", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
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
    expect(getProps().step).toBe("refund-cleaning-up")
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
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
    // refund hook's cancel().
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("refund-cleaning-up")
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "cancelled-local",
        kind: "paylink-refund",
      }),
    )

    resolveRefund?.({ success: false, error: "AbortError", queueId: "queue-refund-1" })
    await flushMicrotasks()
  })

  it("double-tap during refund-cleaning-up: second tap is swallowed (no extra requestLocalCancel)", async () => {
    let resolveRefund: ((r: PaylinkResult) => void) | undefined
    mocks.refundDirectPaylink.mockImplementation(
      () =>
        new Promise<PaylinkResult>((res) => {
          resolveRefund = res
        }),
    )
    // Cancel writeback hangs so step stays in "refund-cleaning-up".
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
    expect(getProps().step).toBe("refund-cleaning-up")
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)

    // Second Back tap while refund-cleaning-up — wrapper-level swallow path.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("refund-cleaning-up")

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
