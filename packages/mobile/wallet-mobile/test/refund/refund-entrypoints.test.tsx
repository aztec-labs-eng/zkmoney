// @vitest-environment jsdom
/**
 * Refund entry-points (Unit 4) — confirmation-first onRefund wiring.
 *
 * All three tx-detail entry points (Activity / Home / Payments) wire their
 * `NativeTxDetailView.onRefund` to the same confirmation-first shape:
 *   (1) capture the selected tx's `paylink.claimURL`,
 *   (2) keep that tab's own detail sheet behind the confirm sheet,
 *   (3) close the detail sheet only when the user confirms the refund.
 *
 * Rendering a whole tab page in Vitest would require mocking the entire
 * native-ui + hook surface; the load-bearing behavior is the handler contract,
 * so we exercise it directly through the real `RefundFlowContext`. This is the
 * exact closure each tab installs (Home reads `topOverlay.selectedTx`, Payments
 * / Activity read their `selectedTx` / `liveSelectedTx` — same shape).
 */

import React, { useCallback, useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { RefundFlowContext, type RefundFlowValue } from "../../src/refund/useRefundFlow"

type SelTx = { paylink?: { claimURL?: string }; amountFormatted?: string } | null

// Harness reproducing a tab's close-on-tap onRefund handler + its sheet-close
// side effect. `closeSheet` stands in for setSelectedTx(null) /
// dispatchTopOverlay(close).
function TabRefundHarness({
  initialSelected,
  onClosed,
}: {
  initialSelected: SelTx
  onClosed: () => void
}) {
  const [selectedTx, setSelectedTx] = useState<SelTx>(initialSelected)
  const ctx = React.useContext(RefundFlowContext)!

  const handleRefund = useCallback(() => {
    const url = selectedTx?.paylink?.claimURL
    const amount = selectedTx?.amountFormatted ?? ""
    if (!url) return
    ctx.startRefund(url, amount, {
      onConfirmed: () => {
        setSelectedTx(null)
        onClosed()
      },
    })
  }, [selectedTx, ctx, onClosed])

  // Expose the handler + the live "sheet open" state to the test.
  ;(globalThis as unknown as { __tabHarness?: unknown }).__tabHarness = {
    handleRefund,
    sheetOpen: selectedTx !== null,
  }
  return null
}

function getHarness(): { handleRefund: () => void; sheetOpen: boolean } {
  return (
    globalThis as unknown as { __tabHarness: { handleRefund: () => void; sheetOpen: boolean } }
  ).__tabHarness
}

function renderTab(initialSelected: SelTx) {
  const startRefund = vi.fn<RefundFlowValue["startRefund"]>()
  const onClosed = vi.fn()
  const value: RefundFlowValue = {
    step: "idle",
    provingStage: "",
    provingElapsed: 0,
    refundAmount: "",
    startRefund,
    confirmRefund: vi.fn(),
    cancelConfirm: vi.fn(),
    requestCancel: vi.fn(),
  }
  render(
    <RefundFlowContext.Provider value={value}>
      <TabRefundHarness initialSelected={initialSelected} onClosed={onClosed} />
    </RefundFlowContext.Provider>,
  )
  return { startRefund, onClosed }
}

afterEach(() => {
  delete (globalThis as unknown as { __tabHarness?: unknown }).__tabHarness
})

describe("refund entry-points — confirmation-first", () => {
  it("a refundable paylink → keeps the sheet open until the refund is confirmed", () => {
    const { startRefund, onClosed } = renderTab({
      paylink: { claimURL: "paylink.zk.money/claim#abc" },
      amountFormatted: "-$25.00",
    })
    act(() => {
      getHarness().handleRefund()
    })
    expect(onClosed).not.toHaveBeenCalled()
    expect(getHarness().sheetOpen).toBe(true)
    expect(startRefund).toHaveBeenCalledWith(
      "paylink.zk.money/claim#abc",
      "-$25.00",
      expect.objectContaining({ onConfirmed: expect.any(Function) }),
    )

    act(() => {
      startRefund.mock.calls[0][2]?.onConfirmed?.()
    })
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(getHarness().sheetOpen).toBe(false)
  })

  it("a tx with no paylink.claimURL → guarded no-op (sheet stays open, startRefund not called)", () => {
    const { startRefund, onClosed } = renderTab({ paylink: {} })
    act(() => {
      getHarness().handleRefund()
    })
    expect(onClosed).not.toHaveBeenCalled()
    expect(getHarness().sheetOpen).toBe(true)
    expect(startRefund).not.toHaveBeenCalled()
  })

  it("a non-paylink tx → guarded no-op (no crash, no startRefund)", () => {
    const { startRefund } = renderTab({})
    act(() => {
      getHarness().handleRefund()
    })
    expect(startRefund).not.toHaveBeenCalled()
  })
})
