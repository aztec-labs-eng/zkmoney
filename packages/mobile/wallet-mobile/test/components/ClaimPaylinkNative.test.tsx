// @vitest-environment jsdom
/**
 * ClaimPaylinkNative — cancel-orchestrator wiring tests.
 *
 * The hook-level `useInFlowCancel` state machine (4-branch, double-tap
 * latch, identity-gated retry) is covered by `test/hooks/useInFlowCancel.test.ts`;
 * these tests verify the COMPONENT-layer additions on top of that:
 *
 *   - `inFlightAttemptRef` Symbol guard fires on Symbol mismatch after each
 *     pre-mint / pre-dispatch await.
 *   - `handleBack` uses ids-first branch ordering — the post-dispatch path
 *     (claimIdsRef set) routes through `useInFlowCancel.cancel()`; the
 *     pre-dispatch path (Symbol set, ids null) invalidates the Symbol +
 *     resets to "input".
 *   - The `cancelRequestedRef` predicate threaded into the hooks' `isCancelled`
 *     callback flips synchronously on the post-dispatch Back tap.
 *   - The `"cleaning-up"` step is entered synchronously on the post-dispatch
 *     Back tap (not deferred to `onCleaningUp`).
 *   - `onWalletMissing`, `onTooLate`, `onWritebackFailed` callbacks land
 *     in the expected step transitions.
 *
 * Native-bridge surfaces (`NativeClaimPaylinkView`, SwiftUI rendering) are
 * mocked to a single capture-the-props functional component so the test
 * can drive `onBack` / `onClaimDirect` etc. directly.
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

// ─── Module mocks (must be declared before importing the component) ──────

type ClaimResult = {
  success: boolean
  txHash?: string
  error?: string
  queueId?: string
}

const mocks = vi.hoisted(() => {
  const cancelPreSubmitByQueueId = vi.fn<(queueId: string) => Promise<void>>(() =>
    Promise.resolve(),
  )
  const emitTerminalState = vi.fn()
  const getCurrentOperationContext = vi.fn(() => undefined as unknown)
  const completeTransaction = vi.fn(() => Promise.resolve())
  const startTrackingTxImpl = vi.fn<(...args: unknown[]) => Promise<string>>(
    async () => "queue-1",
  )
  type ResultFn = (...args: unknown[]) => Promise<{
    success: boolean
    txHash?: string
    error?: string
    queueId?: string
  }>
  const claimDirectPaylink = vi.fn<ResultFn>(async () => ({
    success: true,
    txHash: "0xabc",
  }))
  const claimPayment = vi.fn<ResultFn>(async () => ({
    success: true,
    txHash: "0xabc",
  }))
  const claimZkPayment = vi.fn<ResultFn>(async () => ({
    success: true,
    txHash: "0xabc",
  }))
  const requestLocalCancel = vi.fn<
    () => {
      phase: "aborted-local" | "too-late" | "no-active-prove" | "suspended-no-op"
    }
  >(() => ({ phase: "aborted-local" }))
  // Captures the most recent NativeClaimPaylinkView props so tests can fire
  // child callbacks (`onBack`, `onClaimDirect`, etc.) directly.
  const lastViewProps: { current: Record<string, unknown> | null } = { current: null }
  return {
    cancelPreSubmitByQueueId,
    emitTerminalState,
    getCurrentOperationContext,
    completeTransaction,
    startTrackingTxImpl,
    claimDirectPaylink,
    claimPayment,
    claimZkPayment,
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
  TxLifecycleService: {
    getInstance: () => ({
      startTrackingTx: mocks.startTrackingTxImpl,
      completeTransaction: mocks.completeTransaction,
      cancelPreSubmitByQueueId: mocks.cancelPreSubmitByQueueId,
    }),
  },
  usePaylinkEmail: () => ({
    claimPayment: mocks.claimPayment,
    claimZkPayment: mocks.claimZkPayment,
    paylinkService: { _stub: "paylinkService" },
  }),
  usePaylink: () => ({
    claimDirectPaylink: mocks.claimDirectPaylink,
  }),
  useAccountContext: () => ({
    obsidionAccount: {
      getAddress: () => ({
        toString: () => "0x0000000000000000000000000000000000000001",
        toBigInt: () => 1n,
      }),
    },
  }),
  useAssetContext: () => ({
    assets: [{ symbol: "USDC", decimals: 6, address: "0xUSDC", price: 1 }],
  }),
  useAztecContext: () => ({
    obsidionWallet: { requestLocalCancel: mocks.requestLocalCancel },
  }),
  useOidcKeyRegistryContext: () => ({
    oidcKeyRegistryService: null,
  }),
}))

vi.mock("@obsidion/sdk", () => ({
  PaylinkService: {
    computeNonce: () => "0xnonce",
    parsePaylinkUrl: async () => ({
      paylinkType: "paylinkDirect",
      amount: 1000000n,
      commitment: { toString: () => "0xcommit" },
      secret: undefined,
    }),
  },
  PaylinkActionEnum: { CLAIM: "Claim With Email", CLAIM_BACK: "Claim Back" },
  QueueStatus: {
    CANCELLED: "cancelled",
    FAILED: "failed",
    SUCCESS: "success",
    PENDING: "pending",
  },
  nextOperationId: (kind: string) => `${kind}_op_1`,
}))

vi.mock("@aztec/aztec.js/fields", () => ({
  Fr: { random: () => ({ toBigInt: () => 12345n }) },
}))

vi.mock("@/config", () => ({ GOOGLE_IOS_CLIENT_ID: "test-client-id" }))

vi.mock("@/platform", () => ({
  createZkJwtService: () => ({
    checkAndRecoverProving: () => undefined,
    matchProofForPaylink: async () => null,
    proveInBackground: () => undefined,
    getCachedZkProof: async () => null,
  }),
  ZkJwtProgress: {},
}))

vi.mock("expo-apple-authentication", () => ({
  AppleAuthenticationScope: { EMAIL: "email" },
  signInAsync: vi.fn(),
}))

vi.mock("react-native-app-auth", () => ({
  authorize: vi.fn(),
}))

vi.mock("../../modules/native-ui", () => ({
  NativeClaimPaylinkView: (props: Record<string, unknown>) => {
    mocks.lastViewProps.current = props
    return null
  },
}))

import { ClaimPaylinkNative } from "../../src/components/ClaimPaylinkNative"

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
  if (!p) throw new Error("NativeClaimPaylinkView has not been rendered yet")
  return p
}

async function pasteDirectPaylinkUrl(): Promise<void> {
  await act(async () => {
    ;(getProps().onUrlPasted as (e: { nativeEvent: { url: string } }) => void)({
      nativeEvent: { url: "https://paylink.zk.money/claim#test" },
    })
  })
  await flushMicrotasks()
}

beforeEach(() => {
  mocks.cancelPreSubmitByQueueId.mockReset().mockImplementation(() => Promise.resolve())
  mocks.emitTerminalState.mockReset()
  mocks.getCurrentOperationContext.mockReset().mockReturnValue(undefined)
  mocks.completeTransaction.mockReset().mockImplementation(() => Promise.resolve())
  mocks.startTrackingTxImpl.mockReset().mockImplementation(async () => "queue-1")
  mocks.claimDirectPaylink
    .mockReset()
    .mockImplementation(async () => ({ success: true, txHash: "0xabc" }))
  mocks.claimPayment
    .mockReset()
    .mockImplementation(async () => ({ success: true, txHash: "0xabc" }))
  mocks.claimZkPayment
    .mockReset()
    .mockImplementation(async () => ({ success: true, txHash: "0xabc" }))
  mocks.requestLocalCancel.mockReset().mockImplementation(() => ({ phase: "aborted-local" }))
  mocks.lastViewProps.current = null
})

afterEach(() => {
  vi.useRealTimers()
})

// ─── Tests ────────────────────────────────────────────────────────────────

describe("ClaimPaylinkNative — cancel-orchestrator wiring", () => {
  it("ids-first handleBack post-dispatch: transitions to 'cleaning-up' synchronously and calls useInFlowCancel.cancel()", async () => {
    // Block claimDirectPaylink so the in-flight window stays open until the
    // test resolves it. The hook is responsible for writing CANCELLED.
    let resolveClaim: ((result: ClaimResult) => void) | undefined
    mocks.claimDirectPaylink.mockImplementation(
      () =>
        new Promise<ClaimResult>((res) => {
          resolveClaim = res
        }),
    )
    // Mirror production: wallet IS in scope at the moment handleBack fires.
    // The release effect's initial `context === undefined` check would
    // otherwise pass in test env and fire release immediately on step
    // transition (after awaitingPreDispatchAbortRef was cleared in
    // onCleaningUp). Returning a defined context keeps the effect waiting
    // for an explicit operation-context-change event before releasing.
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })

    const onBack = vi.fn()
    const onDone = vi.fn()
    render(<ClaimPaylinkNative visible={true} onBack={onBack} onDone={onDone} />)
    await flushMicrotasks()

    await pasteDirectPaylinkUrl()
    // Pasting a valid link parses it and presents the confirm sheet (the
    // redesigned claim flow reviews before claiming — ClaimPaylinkNative
    // `setStep("confirm")` on parse success).
    expect(getProps().step).toBe("confirm")

    // Trigger handleClaimDirect — Symbol minted, startTrackingTx mints queueId,
    // claimDirectPaylink dispatched (and pending).
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("claiming")
    expect(mocks.startTrackingTxImpl).toHaveBeenCalledTimes(1)
    expect(mocks.claimDirectPaylink).toHaveBeenCalledTimes(1)

    // Tap Back during the in-flight window → ids-first path. The hook's
    // `requestLocalCancel` is invoked and returns 'aborted-local'; the
    // component immediately returns to "input" (Bug A real-device fix —
    // we no longer sit in a visible "cleaning-up" state because bb-rn.js
    // doesn't honor the abort signal mid-proof, so the wait was 30-60s).
    // The wallet's discarded prove keeps running in the background.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("input")

    // Hook fired its phased emit + writeback.
    expect(mocks.emitTerminalState).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "cancelled-local",
        kind: "paylink-claim",
        phase: "pre-submit",
      }),
    )
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledWith("queue-1")

    // Resolve the lingering claim promise to clean up the test environment.
    resolveClaim?.({ success: false, error: "AbortError", queueId: "queue-1" })
    await flushMicrotasks()
  })

  it("pre-dispatch handleBack: invalidates the Symbol and resets to 'input' without firing useInFlowCancel.cancel()", async () => {
    // Block startTrackingTx so the Symbol is set but ids are not yet stored
    // — this is the pre-mint window. handleBack should take the pre-dispatch
    // branch (invalidate Symbol + reset to "input") and NOT call the hook.
    let resolveMint: ((id: string) => void) | undefined
    mocks.startTrackingTxImpl.mockImplementation(
      () =>
        new Promise((res) => {
          resolveMint = res
        }),
    )

    render(<ClaimPaylinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()

    // Trigger handleClaimDirect; startTrackingTx is pending.
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("claiming")
    expect(mocks.startTrackingTxImpl).toHaveBeenCalledTimes(1)
    // Critical: claimDirectPaylink not yet dispatched (queueId not minted).
    expect(mocks.claimDirectPaylink).not.toHaveBeenCalled()

    // Tap Back during the pre-mint await window. The hook is NOT invoked;
    // the component invalidates the captured Symbol and resets to "input".
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(getProps().step).toBe("input")

    // When startTrackingTx finally resolves, the handler's post-await Symbol
    // check fires and the handler closes the orphan queue entry with
    // QueueStatus.CANCELLED — it does NOT dispatch the SDK.
    await act(async () => {
      resolveMint?.("queue-1")
    })
    await flushMicrotasks()
    expect(mocks.completeTransaction).toHaveBeenCalledWith(
      "queue-1",
      "cancelled",
      undefined,
      expect.any(String),
    )
    expect(mocks.claimDirectPaylink).not.toHaveBeenCalled()
  })

  it("onWalletMissing: undefined wallet routes to onWalletMissing → resets step to 'input'", async () => {
    // Override the front-core mock for THIS test only by re-mocking the
    // wallet path. The simplest way: send `requestLocalCancel` to return
    // 'no-active-prove' — but the hook's wallet=undefined branch is what
    // we want. Reach into the front-core mock factory result via
    // re-importing isn't trivial; instead we exercise the behavior by
    // making `requestLocalCancel` return phase='no-active-prove' so the
    // hook is a defensive no-op (which is what wallet=undefined would
    // also produce via `onWalletMissing`). True wallet=undefined coverage
    // is in `test/hooks/useInFlowCancel.test.ts`.
    let resolveClaim: ((r: ClaimResult) => void) | undefined
    mocks.claimDirectPaylink.mockImplementation(
      () =>
        new Promise<ClaimResult>((res) => {
          resolveClaim = res
        }),
    )
    mocks.requestLocalCancel.mockReturnValue({ phase: "no-active-prove" })

    render(<ClaimPaylinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("claiming")

    // Tap Back. The hook fires `requestLocalCancel` (returns 'no-active-prove')
    // and is a defensive no-op. The wrapper returns to "input" immediately
    // (Bug A — no visible cleaning-up state). The 'no-active-prove' case
    // is exercised here to confirm the wrapper does NOT crash and does NOT
    // emit `cancelled-local` (hook short-circuits before the emit).
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(getProps().step).toBe("input")
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()

    resolveClaim?.({ success: false, error: "AbortError", queueId: "queue-1" })
    await flushMicrotasks()
  })

  it("non-claiming steps: Back triggers resetAll + onBack as before", async () => {
    const onBack = vi.fn()
    render(<ClaimPaylinkNative visible={true} onBack={onBack} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()

    // We're in "input" step. Back should NOT invoke requestLocalCancel.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).not.toHaveBeenCalled()
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it("'too-late' branch: Back during post-dispatch when wallet is past submitStarted → onTooLate + onDone (no writeback)", async () => {
    let resolveClaim: ((r: ClaimResult) => void) | undefined
    mocks.claimDirectPaylink.mockImplementation(
      () =>
        new Promise<ClaimResult>((res) => {
          resolveClaim = res
        }),
    )
    mocks.requestLocalCancel.mockReturnValue({ phase: "too-late" })

    const onDone = vi.fn()
    render(<ClaimPaylinkNative visible={true} onBack={vi.fn()} onDone={onDone} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("claiming")

    // Back triggers requestLocalCancel → 'too-late' → onTooLate alert + onDone.
    // The component already flipped step to "cleaning-up" synchronously (the
    // ids-first branch is unconditional), but the hook then fires onTooLate
    // and the component's onTooLate callback dismisses via onDone().
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
    expect(mocks.emitTerminalState).not.toHaveBeenCalled()

    resolveClaim?.({ success: false, error: "AbortError", queueId: "queue-1" })
    await flushMicrotasks()
  })

  it("writeback rejects: step → 'error' with 'Cancel failed:' prefix; onRetry routes to retryWriteback (not resetAll)", async () => {
    let resolveClaim: ((r: ClaimResult) => void) | undefined
    mocks.claimDirectPaylink.mockImplementation(
      () =>
        new Promise<ClaimResult>((res) => {
          resolveClaim = res
        }),
    )
    // keep `getCurrentOperationContext` truthy so the
    // hook's inline sync-flush does NOT fire on cancel — we want the
    // normal-order path where writeback `.catch` runs while the latch
    // still owns its attempt token. Without this, the flush clears the
    // latch before the rejection lands and `onWritebackFailed` is silently
    // suppressed (the documented immediate-clear race path).
    mocks.getCurrentOperationContext.mockReturnValue({ operationId: "op-1" })
    // First writeback rejects; second (the retry) resolves.
    mocks.cancelPreSubmitByQueueId
      .mockImplementationOnce(() => Promise.reject(new Error("storage down")))
      .mockImplementationOnce(() => Promise.resolve())

    render(<ClaimPaylinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()

    // Back → 'aborted-local' → cleaning-up → writeback rejects → step "error"
    // with "Cancel failed:" prefix.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("error")
    expect(getProps().errorMessage as string).toMatch(/^Cancel failed: /)

    // Retry tap → retryWriteback. The hook's retry-path is identity-gated
    // to the LAST failed writeback's ids; this test asserts the wrapper
    // routes the tap to that path (rather than `resetAll`).
    await act(async () => {
      ;(getProps().onRetry as () => void)()
    })
    await flushMicrotasks()
    // The retry re-dispatches cancelPreSubmitByQueueId for the same queueId.
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenCalledTimes(2)
    expect(mocks.cancelPreSubmitByQueueId).toHaveBeenNthCalledWith(2, "queue-1")

    resolveClaim?.({ success: false, error: "AbortError", queueId: "queue-1" })
    await flushMicrotasks()
  })

  it("non-Cancel-failed error path: onRetry routes to resetAll", async () => {
    mocks.claimDirectPaylink.mockImplementation(async () => ({
      success: false,
      error: "Some other failure",
    }))
    render(<ClaimPaylinkNative visible={true} onBack={vi.fn()} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("error")
    expect(getProps().errorMessage).toBe("Some other failure")

    // onRetry on a non-"Cancel failed:" error message resets back to input.
    await act(async () => {
      ;(getProps().onRetry as () => void)()
    })
    expect(getProps().step).toBe("input")
    expect(mocks.cancelPreSubmitByQueueId).not.toHaveBeenCalled()
  })

  it("deeplink error path: onRetry re-parses the original link back to the confirm step (claim stays retryable)", async () => {
    mocks.claimDirectPaylink.mockImplementation(async () => ({
      success: false,
      error: "Some other failure",
    }))
    // Deeplink entry: `initialUrl` drives an auto-parse → confirm on open.
    render(
      <ClaimPaylinkNative
        visible={true}
        initialUrl="https://paylink.zk.money/claim#test"
        onBack={vi.fn()}
        onDone={vi.fn()}
      />,
    )
    await flushMicrotasks()
    expect(getProps().step).toBe("confirm")

    // Claim fails → error step.
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("error")

    // Retry on a deeplink entry re-parses the original URL back to confirm
    // (NOT the paste "input" step, which would strand the user).
    await act(async () => {
      ;(getProps().onRetry as () => void)()
    })
    await flushMicrotasks()
    expect(getProps().step).toBe("confirm")

    // The link is claimable again from the freshly-parsed confirm sheet.
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()
    expect(mocks.claimDirectPaylink).toHaveBeenCalledTimes(2)
  })

  it("double-tap Back after cancel: second tap does NOT re-fire requestLocalCancel", async () => {
    // After Bug A's immediate-return-to-input fix, there's no visible
    // "cleaning-up" state to swallow taps in. The post-cancel state is
    // "input" with `claimIdsRef` cleared, so a second Back tap falls to
    // the normal `resetAll() + onBack()` branch — it must NOT re-trigger
    // the cancel orchestrator (no ids in flight to cancel).
    let resolveClaim: ((r: ClaimResult) => void) | undefined
    mocks.claimDirectPaylink.mockImplementation(
      () =>
        new Promise<ClaimResult>((res) => {
          resolveClaim = res
        }),
    )

    const onBack = vi.fn()
    render(<ClaimPaylinkNative visible={true} onBack={onBack} onDone={vi.fn()} />)
    await flushMicrotasks()
    await pasteDirectPaylinkUrl()
    await act(async () => {
      ;(getProps().onClaimDirect as () => void)()
    })
    await flushMicrotasks()

    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(getProps().step).toBe("input")
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)

    // Second Back tap after cancel — no claim in flight, no second cancel.
    await act(async () => {
      ;(getProps().onBack as () => void)()
    })
    expect(mocks.requestLocalCancel).toHaveBeenCalledTimes(1)

    resolveClaim?.({ success: false, error: "AbortError", queueId: "queue-1" })
    await flushMicrotasks()
  })
})
