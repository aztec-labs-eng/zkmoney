// @vitest-environment jsdom
/**
 * RefundProgressOverlay (Unit 3) — per-tab native progress surface.
 *
 * Covers:
 *   - mounts `NativeSendFundsLinkView` with step="refunding" and forwards the
 *     provider's `provingStage` / `provingElapsed`;
 *   - `onRefundCancel` calls the provider's `requestCancel`;
 *   - `step === "idle"` renders nothing interactive (pointerEvents: none);
 *   - visibility depends ONLY on the provider `step`, not on any tab's
 *     `selectedTx` — so the overlay survives a tab switch mid-prove.
 *
 * `useRefundFlow` is driven directly via a controllable fake context value so
 * the overlay is exercised in isolation from the provider machinery (which has
 * its own suite). `NativeSendFundsLinkView` is mocked to a capture-the-props
 * component.
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

const mocks = vi.hoisted(() => {
  const lastViewProps: { current: Record<string, unknown> | null } = { current: null }
  return { lastViewProps }
})

vi.mock("../../modules/native-ui", () => ({
  NativeSendFundsLinkView: (props: Record<string, unknown>) => {
    mocks.lastViewProps.current = props
    return null
  },
}))

import { RefundProgressOverlay } from "../../src/refund/RefundProgressOverlay"
import { RefundFlowContext, type RefundFlowValue } from "../../src/refund/useRefundFlow"

function getProps(): Record<string, unknown> {
  const p = mocks.lastViewProps.current
  if (!p) throw new Error("NativeSendFundsLinkView has not been rendered yet")
  return p
}

function renderOverlay(value: Partial<RefundFlowValue>) {
  const requestCancel = (value.requestCancel ?? vi.fn()) as RefundFlowValue["requestCancel"]
  const confirmRefund = (value.confirmRefund ?? vi.fn()) as RefundFlowValue["confirmRefund"]
  const cancelConfirm = (value.cancelConfirm ?? vi.fn()) as RefundFlowValue["cancelConfirm"]
  const full: RefundFlowValue = {
    step: value.step ?? "idle",
    provingStage: value.provingStage ?? "",
    provingElapsed: value.provingElapsed ?? 0,
    refundAmount: value.refundAmount ?? "",
    startRefund: value.startRefund ?? vi.fn(),
    confirmRefund,
    cancelConfirm,
    requestCancel,
  }
  const utils = render(
    <RefundFlowContext.Provider value={full}>
      <RefundProgressOverlay />
    </RefundFlowContext.Provider>,
  )
  return { ...utils, requestCancel, confirmRefund, cancelConfirm }
}

beforeEach(() => {
  mocks.lastViewProps.current = null
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("RefundProgressOverlay — refunding", () => {
  it("mounts the native view with step='refunding' and forwards stage/elapsed", () => {
    renderOverlay({ step: "refunding", provingStage: "proving", provingElapsed: 12 })
    expect(getProps().visible).toBe(true)
    expect(getProps().step).toBe("refunding")
    expect(getProps().provingStage).toBe("proving")
    expect(getProps().provingElapsed).toBe(12)
    expect(getProps().pointerEvents).toBe("auto")
  })

  it("onRefundCancel calls the provider's requestCancel", () => {
    const { requestCancel } = renderOverlay({ step: "refunding" })
    act(() => {
      ;(getProps().onRefundCancel as () => void)()
    })
    expect(requestCancel).toHaveBeenCalledTimes(1)
  })

  it("propagates updated stage/elapsed when the provider value changes", () => {
    const { rerender, requestCancel } = renderOverlay({
      step: "refunding",
      provingStage: "simulating",
      provingElapsed: 1,
    })
    expect(getProps().provingStage).toBe("simulating")

    const next: RefundFlowValue = {
      step: "refunding",
      provingStage: "mining",
      provingElapsed: 30,
      refundAmount: "",
      startRefund: vi.fn(),
      confirmRefund: vi.fn(),
      cancelConfirm: vi.fn(),
      requestCancel,
    }
    act(() => {
      rerender(
        <RefundFlowContext.Provider value={next}>
          <RefundProgressOverlay />
        </RefundFlowContext.Provider>,
      )
    })
    expect(getProps().provingStage).toBe("mining")
    expect(getProps().provingElapsed).toBe(30)
  })
})

describe("RefundProgressOverlay — confirm", () => {
  it("mounts step='refund-confirm' with the stashed amount when step is confirm", () => {
    renderOverlay({ step: "confirm", refundAmount: "-$25.00" })
    expect(getProps().visible).toBe(true)
    expect(getProps().step).toBe("refund-confirm")
    expect(getProps().amount).toBe("-$25.00")
    expect(getProps().pointerEvents).toBe("auto")
  })

  it("onConfirmRefund calls the provider's confirmRefund", () => {
    const { confirmRefund } = renderOverlay({ step: "confirm" })
    act(() => {
      ;(getProps().onConfirmRefund as () => void)()
    })
    expect(confirmRefund).toHaveBeenCalledTimes(1)
  })

  it("onBack (sheet close) calls the provider's cancelConfirm", () => {
    const { cancelConfirm } = renderOverlay({ step: "confirm" })
    act(() => {
      ;(getProps().onBack as () => void)()
    })
    expect(cancelConfirm).toHaveBeenCalledTimes(1)
  })
})

describe("RefundProgressOverlay — refunding render uses step='refunding'", () => {
  it("non-confirm in-flight steps drive step='refunding'", () => {
    renderOverlay({ step: "refunding" })
    expect(getProps().step).toBe("refunding")
  })
})

describe("RefundProgressOverlay — idle", () => {
  it("renders nothing interactive when step is idle (pointerEvents: none, not visible)", () => {
    renderOverlay({ step: "idle" })
    expect(getProps().visible).toBe(false)
    expect(getProps().pointerEvents).toBe("none")
  })
})

describe("RefundProgressOverlay — visibility independent of selectedTx", () => {
  it("is visible from the provider step alone, with no tab/selectedTx input", () => {
    // The overlay receives no per-tab state — only the provider value. A
    // `refunding` step makes it visible regardless of which tab renders it,
    // which is what lets it survive a tab switch mid-prove.
    renderOverlay({ step: "refunding" })
    expect(getProps().visible).toBe(true)
  })
})
