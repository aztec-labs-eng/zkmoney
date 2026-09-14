import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act } from "@testing-library/react"

// ---------------------------------------------------------------------------
// useRefundPaylink composes usePaylink (direct) + usePaylinkEmail (email/zk)
// and orchestrates row resolution → param decode → dispatch. The two refund
// hooks are mocked at the module boundary so the test observes which path the
// wrapper routes to and what it forwards; storage and refundParamsFromRow are
// mocked so the test stays on orchestration, not the inner hooks' plumbing.
// ---------------------------------------------------------------------------

const {
  getTransactions,
  refundPaylinkMock,
  refundPaymentMock,
  refundParamsFromRowMock,
  paylinkServiceStub,
} = vi.hoisted(() => ({
  getTransactions: vi.fn().mockResolvedValue([]),
  refundPaylinkMock: vi.fn(),
  refundPaymentMock: vi.fn(),
  refundParamsFromRowMock: vi.fn(),
  paylinkServiceStub: { _id: "paylinkService" },
}))

vi.mock("../../src/core", async () => {
  const actual = await vi.importActual<typeof import("../../src/core")>("../../src/core")
  return {
    ...actual,
    TransactionStorage: { get: vi.fn(() => ({ getTransactions })) },
    refundParamsFromRow: refundParamsFromRowMock,
  }
})

vi.mock("../../src/hooks/usePaylink", () => ({
  usePaylink: () => ({ refundPaylink: refundPaylinkMock }),
}))

vi.mock("../../src/hooks/usePaylinkEmail", () => ({
  usePaylinkEmail: () => ({ refundPayment: refundPaymentMock, paylinkService: paylinkServiceStub }),
}))

// Import AFTER mocks.
import { useRefundPaylink } from "../../src/hooks/useRefundPaylink"

const CLAIM_URL = "https://paylink/claim#abc"

const payRow = (overrides: Record<string, unknown> = {}) => ({
  emailPaymentAction: "Pay To Email",
  paylink: CLAIM_URL,
  isRefunded: false,
  memo: "for lunch",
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
  operationId: "op-refund",
  txHash: "0xok",
  ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  getTransactions.mockResolvedValue([payRow()])
  refundParamsFromRowMock.mockResolvedValue(directParams())
  refundPaylinkMock.mockResolvedValue(okResult())
  refundPaymentMock.mockResolvedValue(okResult())
})

describe("useRefundPaylink.startRefund", () => {
  it("happy path (direct): resolves row, decodes params, dispatches refundPaylink with the row's memo", async () => {
    refundParamsFromRowMock.mockResolvedValue(directParams())
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(refundPaylinkMock).toHaveBeenCalledWith(
      expect.objectContaining({ paylinkType: "paylinkDirect" }),
      { memo: "for lunch" },
    )
    expect(refundPaymentMock).not.toHaveBeenCalled()
    expect(res).toMatchObject({
      success: true,
      queueId: "q-refund",
      operationId: "op-refund",
      txHash: "0xok",
    })
    unmount()
  })

  it("happy path (email/zk): routes to refundPayment", async () => {
    refundParamsFromRowMock.mockResolvedValue(emailParams())
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(refundPaymentMock).toHaveBeenCalledTimes(1)
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    expect(res).toMatchObject({ success: true })
    unmount()
  })

  it("no matching PAY row → not-found error, no dispatch", async () => {
    getTransactions.mockResolvedValue([])
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/find this paylink/i)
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
      res = await result.current.startRefund(CLAIM_URL)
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
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/find this paylink/i)
    expect(refundPaylinkMock).not.toHaveBeenCalled()
    unmount()
  })

  it("refundParamsFromRow returns null → cannot-refund error, no dispatch", async () => {
    refundParamsFromRowMock.mockResolvedValue(null)
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/can no longer be refunded/i)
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
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/already in progress/i)
    unmount()
  })

  it("forwards a submitted-but-untracked failure with its hash and ids", async () => {
    refundPaylinkMock.mockResolvedValue({
      success: false,
      error: "Submitted; tracking failed: disk",
      queueId: "q-refund",
      operationId: "op-refund",
      txHash: "0xsubmitted",
      submittedTrackingFailed: true,
    })
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({
      success: false,
      queueId: "q-refund",
      operationId: "op-refund",
      txHash: "0xsubmitted",
      submittedTrackingFailed: true,
    })
    unmount()
  })

  it("surfaces the structured error string when the underlying refund fails", async () => {
    refundPaylinkMock.mockResolvedValue({ success: false, error: "boom", queueId: "q-refund" })
    const { result, unmount } = renderHook()

    let res
    await act(async () => {
      res = await result.current.startRefund(CLAIM_URL)
    })

    expect(res).toMatchObject({ success: false, error: "boom", queueId: "q-refund" })
    unmount()
  })

  it("clears isRefunding after the flow settles", async () => {
    const { result, unmount } = renderHook()
    expect(result.current.isRefunding).toBe(false)

    await act(async () => {
      await result.current.startRefund(CLAIM_URL)
    })

    // Released in `finally` regardless of outcome.
    expect(result.current.isRefunding).toBe(false)
    unmount()
  })

  it("clears isRefunding even when the flow errors", async () => {
    refundPaylinkMock.mockRejectedValue(new Error("boom"))
    const { result, unmount } = renderHook()

    await act(async () => {
      await result.current.startRefund(CLAIM_URL)
    })

    expect(result.current.isRefunding).toBe(false)
    unmount()
  })
})
