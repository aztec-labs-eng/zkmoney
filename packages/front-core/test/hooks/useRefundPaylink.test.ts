import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act } from "@testing-library/react"

// ---------------------------------------------------------------------------
// useRefundPaylink composes usePaylink (direct) + usePaylinkEmail (email/zk)
// and orchestrates row resolution → param decode → grace → id mint → dispatch.
// We mock the two refund hooks at the module boundary so we can observe which
// path the orchestrator routes to and what ids it forwards, and mock the
// front-core surfaces (storage, lifecycle, refundParamsFromRow, grace) so the
// test stays focused on orchestration, not the inner hooks' SDK plumbing.
// ---------------------------------------------------------------------------

const {
  getTransactions,
  startTrackingTx,
  refundPaylinkMock,
  refundPaymentMock,
  refundParamsFromRowMock,
  isPaylinkWithinGracePeriodMock,
  nextOperationIdMock,
  paylinkServiceStub,
} = vi.hoisted(() => ({
  getTransactions: vi.fn().mockResolvedValue([]),
  startTrackingTx: vi.fn().mockResolvedValue("q-refund"),
  refundPaylinkMock: vi.fn(),
  refundPaymentMock: vi.fn(),
  refundParamsFromRowMock: vi.fn(),
  isPaylinkWithinGracePeriodMock: vi.fn().mockReturnValue(false),
  nextOperationIdMock: vi.fn().mockReturnValue("op-refund"),
  paylinkServiceStub: { _id: "paylinkService" },
}))

vi.mock("../../src/core", async () => {
  const actual = await vi.importActual<typeof import("../../src/core")>("../../src/core")
  return {
    ...actual,
    TxLifecycleService: { getInstance: vi.fn(() => ({ startTrackingTx })) },
    TransactionStorage: { get: vi.fn(() => ({ getTransactions })) },
    refundParamsFromRow: refundParamsFromRowMock,
    isPaylinkWithinGracePeriod: isPaylinkWithinGracePeriodMock,
  }
})

vi.mock("../../src/hooks/usePaylink", () => ({
  usePaylink: () => ({ refundPaylink: refundPaylinkMock }),
}))

vi.mock("../../src/hooks/usePaylinkEmail", () => ({
  usePaylinkEmail: () => ({ refundPayment: refundPaymentMock, paylinkService: paylinkServiceStub }),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return { ...actual, nextOperationId: nextOperationIdMock }
})

// Import AFTER mocks.
import { useRefundPaylink } from "../../src/hooks/useRefundPaylink"
import { PAYLINK_ALREADY_SPENT_MESSAGE } from "../../src/core"

const CLAIM_URL = "https://paylink/claim#abc"

const payRow = (overrides: Record<string, unknown> = {}) => ({
  emailPaymentAction: "Pay To Email",
  paylink: CLAIM_URL,
  isRefunded: false,
  ...overrides,
})

const directParams = () => ({ paylinkType: "paylinkDirect", secret: { toString: () => "s" } })
const emailParams = () => ({ paylinkType: "paylinkEmail", secret: { toString: () => "s" } })

const renderHook = () => {
  const result: { current: ReturnType<typeof useRefundPaylink> | null } = { current: null }
  const Wrapper = () => {
    result.current = useRefundPaylink()
    return null
  }
  const { unmount } = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof useRefundPaylink> }, unmount }
}

const okResult = (extra: Record<string, unknown> = {}) => ({
  success: true,
  queueId: "q-refund",
  txHash: "0xok",
  ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  getTransactions.mockResolvedValue([payRow()])
  startTrackingTx.mockResolvedValue("q-refund")
  nextOperationIdMock.mockReturnValue("op-refund")
  isPaylinkWithinGracePeriodMock.mockReturnValue(false)
  refundParamsFromRowMock.mockResolvedValue(directParams())
  refundPaylinkMock.mockResolvedValue(okResult())
  refundPaymentMock.mockResolvedValue(okResult())
})

describe("useRefundPaylink.startRefund", () => {
  it("happy path (direct): resolves row, decodes params, mints ids, dispatches refundPaylink", async () => {
    refundParamsFromRowMock.mockResolvedValue(directParams())
    const { result, unmount } = renderHook()
    const onIdsMinted = vi.fn()
    const isCancelled = () => false

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled, onIdsMinted })
    })

    expect(startTrackingTx).toHaveBeenCalledTimes(1)
    expect(onIdsMinted).toHaveBeenCalledWith({ queueId: "q-refund", operationId: "op-refund" })
    // onIdsMinted fires BEFORE dispatch.
    expect(onIdsMinted.mock.invocationCallOrder[0]).toBeLessThan(
      refundPaylinkMock.mock.invocationCallOrder[0],
    )
    expect(refundPaylinkMock).toHaveBeenCalledWith(
      { queueId: "q-refund", operationId: "op-refund" },
      expect.objectContaining({ paylinkType: "paylinkDirect" }),
      false,
      expect.objectContaining({ isCancelled }),
    )
    expect(refundPaymentMock).not.toHaveBeenCalled()
    expect(res).toMatchObject({ success: true, queueId: "q-refund", operationId: "op-refund" })
    unmount()
  })

  it("happy path (email/zk): routes to refundPayment", async () => {
    refundParamsFromRowMock.mockResolvedValue(emailParams())
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(refundPaymentMock).toHaveBeenCalledTimes(1)
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    expect(res).toMatchObject({ success: true })
    unmount()
  })

  it("forwards gracePeriod=true to the dispatch when within the grace window", async () => {
    isPaylinkWithinGracePeriodMock.mockReturnValue(true)
    const { result, unmount } = renderHook()

    await act(async () => {
      await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(refundPaylinkMock.mock.calls[0]?.[2]).toBe(true)
    unmount()
  })

  it("forwards gracePeriod=false when expired (outside the grace window)", async () => {
    isPaylinkWithinGracePeriodMock.mockReturnValue(false)
    const { result, unmount } = renderHook()

    await act(async () => {
      await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(refundPaylinkMock.mock.calls[0]?.[2]).toBe(false)
    unmount()
  })

  it("no matching PAY row → not-found error, no dispatch, no id mint", async () => {
    getTransactions.mockResolvedValue([])
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/find this paylink/i)
    expect(startTrackingTx).not.toHaveBeenCalled()
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    unmount()
  })

  it("excludes CLAIM_BACK / refund rows and already-refunded rows from the match", async () => {
    getTransactions.mockResolvedValue([
      payRow({ emailPaymentAction: "Claim Back" }),
      payRow({ isRefunded: true }),
    ])
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/find this paylink/i)
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    unmount()
  })

  // A migrated row's escrow was already exited to v5 — its refund CTA is dead, so the row
  // must not match here (mirrors the isRefunded exclusion).
  it("excludes a migrated row from the match", async () => {
    getTransactions.mockResolvedValue([payRow({ isMigrated: true })])
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/find this paylink/i)
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    unmount()
  })

  it("refundParamsFromRow returns null → cannot-refund error, no lifecycle row minted", async () => {
    refundParamsFromRowMock.mockResolvedValue(null)
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/can no longer be refunded/i)
    expect(startTrackingTx).not.toHaveBeenCalled()
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    unmount()
  })

  it("propagates the in-flight rejection from the underlying hook", async () => {
    refundPaylinkMock.mockResolvedValue({
      success: false,
      error: "A refund for this paylink is already in progress.",
    })
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/already in progress/i)
    unmount()
  })

  it("maps a thrown already-spent revert to PAYLINK_ALREADY_SPENT_MESSAGE", async () => {
    refundPaylinkMock.mockRejectedValue(new Error("Existing nullifier in the tree"))
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    unmount()
  })

  it("surfaces the structured error string when the underlying refund fails", async () => {
    refundPaylinkMock.mockResolvedValue({ success: false, error: "boom", queueId: "q-refund" })
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(res).toMatchObject({ success: false, error: "boom" })
    unmount()
  })

  it("clears isRefunding after the flow settles", async () => {
    const { result, unmount } = renderHook()
    expect(result.current.isRefunding).toBe(false)

    await act(async () => {
      await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    // Released in `finally` regardless of outcome.
    expect(result.current.isRefunding).toBe(false)
    unmount()
  })

  it("clears isRefunding even when the flow errors", async () => {
    refundPaylinkMock.mockRejectedValue(new Error("boom"))
    const { result, unmount } = renderHook()

    await act(async () => {
      await result.current.startRefund(CLAIM_URL, { isCancelled: () => false })
    })

    expect(result.current.isRefunding).toBe(false)
    unmount()
  })
})
