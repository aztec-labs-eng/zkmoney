/**
 * BottomSheetContext — withdraw cross-tab handler bridge.
 *
 * The withdraw entry points span two tabs. The Payments tab fires
 * `onWithdrawFlowStart()` / `onWithdrawFlowStartForLinkedWallet(params)`, while
 * the Home tab (which hosts <WithdrawFlowNative>) registers the concrete
 * handlers via `setWithdrawFlowStartHandler` /
 * `setWithdrawFlowStartForLinkedWalletHandler` that drive the flow ref. These
 * tests pin that register→fire contract: params are forwarded verbatim, the
 * latest registered handler wins, and firing with no handler (or after the Home
 * tab unmounts and resets to a no-op) is a safe no-op.
 */
import React from "react"
import { act, render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { BottomSheetProvider, useBottomSheet } from "../../src/contexts/BottomSheetContext"

type Ctx = ReturnType<typeof useBottomSheet>

function ContextProbe({ onRender }: { onRender: (ctx: Ctx) => void }) {
  onRender(useBottomSheet())
  return null
}

// Renders the provider and returns a getter for the latest context value. The
// bridge methods are all stable `useCallback`s, so a captured reference stays
// valid across the (register/fire never re-render) test body.
function renderProvider() {
  let latest: Ctx | null = null
  act(() => {
    render(
      <BottomSheetProvider>
        <ContextProbe onRender={(ctx) => (latest = ctx)} />
      </BottomSheetProvider>,
    )
  })
  return () => latest as Ctx
}

describe("BottomSheetContext — withdraw bridge", () => {
  it("onWithdrawFlowStart is a safe no-op when no handler is registered", () => {
    const ctx = renderProvider()
    expect(() => act(() => ctx().onWithdrawFlowStart())).not.toThrow()
  })

  it("onWithdrawFlowStartForLinkedWallet is a safe no-op when no handler is registered", () => {
    const ctx = renderProvider()
    expect(() =>
      act(() => ctx().onWithdrawFlowStartForLinkedWallet({ address: "0xabc" })),
    ).not.toThrow()
  })

  it("fires the registered send-to-L1 handler", () => {
    const ctx = renderProvider()
    const handler = vi.fn()

    act(() => ctx().setWithdrawFlowStartHandler(handler))
    act(() => ctx().onWithdrawFlowStart())

    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("forwards linked-wallet params verbatim to the registered handler", () => {
    const ctx = renderProvider()
    const handler = vi.fn()
    const params = { address: "0x1234567890abcdef1234567890abcdef12345678", alias: "Rainbow" }

    act(() => ctx().setWithdrawFlowStartForLinkedWalletHandler(handler))
    act(() => ctx().onWithdrawFlowStartForLinkedWallet(params))

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith(params)
  })

  it("latest registered handler wins for both bridge channels", () => {
    const ctx = renderProvider()

    const staleSendToL1 = vi.fn()
    const freshSendToL1 = vi.fn()
    act(() => ctx().setWithdrawFlowStartHandler(staleSendToL1))
    act(() => ctx().setWithdrawFlowStartHandler(freshSendToL1))
    act(() => ctx().onWithdrawFlowStart())

    expect(staleSendToL1).not.toHaveBeenCalled()
    expect(freshSendToL1).toHaveBeenCalledTimes(1)

    const staleLinked = vi.fn()
    const freshLinked = vi.fn()
    act(() => ctx().setWithdrawFlowStartForLinkedWalletHandler(staleLinked))
    act(() => ctx().setWithdrawFlowStartForLinkedWalletHandler(freshLinked))
    act(() => ctx().onWithdrawFlowStartForLinkedWallet({ address: "0xabc" }))

    expect(staleLinked).not.toHaveBeenCalled()
    expect(freshLinked).toHaveBeenCalledTimes(1)
  })

  it("resetting to a no-op (Home unmount cleanup) makes subsequent fires no-op", () => {
    const ctx = renderProvider()
    const handler = vi.fn()

    act(() => ctx().setWithdrawFlowStartHandler(handler))
    // Mirrors the Home effect's cleanup: `setWithdrawFlowStartHandler(() => {})`.
    act(() => ctx().setWithdrawFlowStartHandler(() => {}))
    act(() => ctx().onWithdrawFlowStart())

    expect(handler).not.toHaveBeenCalled()
  })
})
