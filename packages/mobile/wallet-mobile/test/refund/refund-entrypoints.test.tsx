// @vitest-environment jsdom
/**
 * Refund entry-points (Unit 4) — close-on-tap onRefund wiring.
 *
 * All three tx-detail entry points (Activity / Home / Payments) wire their
 * `NativeTxDetailView.onRefund` to the same close-on-tap shape:
 *   (1) capture the selected tx's `paylink.claimURL`,
 *   (2) close that tab's own detail sheet immediately,
 *   (3) call `refundFlow.startRefund(url)` only when a url is present.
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
    setSelectedTx(null)
    onClosed()
    if (!url) return
    ctx.startRefund(url, amount)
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
  const startRefund = vi.fn()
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

describe("refund entry-points — close-on-tap", () => {
  it("a refundable paylink → closes the sheet AND calls startRefund(claimURL, amount)", () => {
    const { startRefund, onClosed } = renderTab({
      paylink: { claimURL: "claim.zk.money/abc" },
      amountFormatted: "-$25.00",
    })
    act(() => {
      getHarness().handleRefund()
    })
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(getHarness().sheetOpen).toBe(false)
    expect(startRefund).toHaveBeenCalledWith("claim.zk.money/abc", "-$25.00")
  })

  it("a tx with no paylink.claimURL → guarded no-op (sheet closes, startRefund not called)", () => {
    const { startRefund, onClosed } = renderTab({ paylink: {} })
    act(() => {
      getHarness().handleRefund()
    })
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(getHarness().sheetOpen).toBe(false)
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
