/**
 * useWithdrawIntegration — covers the imperative API surface, address-sheet
 * + onchain-withdraw validation branches, prefill lifecycle, withdraw-funds
 * handlers, and the success auto-close effect. Mocks the tracker, store,
 * useWithdrawFlow, BottomSheetContext, and react-native primitives so the
 * hook can run under jsdom in isolation.
 */

import React from "react"
import { Alert, Linking } from "react-native"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

// ---- Mocks ----------------------------------------------------------------
//
// vi.mock factories are hoisted to the top of the file, so any state they
// close over has to live inside a vi.hoisted block (also hoisted, but
// guaranteed to run before factories).

type FlowStep = "idle" | "amount" | "confirm" | "sending" | "success" | "failed"

const mocks = vi.hoisted(() => {
  const setTabBarHidden = vi.fn()
  const storeGet = vi.fn()
  const trackerRetry = vi.fn(() => Promise.resolve())
  const flowMethods = {
    initiate: vi.fn(),
    setAmount: vi.fn(),
    goToConfirm: vi.fn(),
    submit: vi.fn(() => Promise.resolve()),
    retry: vi.fn(() => Promise.resolve()),
    reset: vi.fn(),
    cancelBeforeSign: vi.fn(() => Promise.resolve()),
  }
  const flowState = { step: "idle" as FlowStep }
  return { setTabBarHidden, storeGet, trackerRetry, flowMethods, flowState }
})

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn(() => Promise.resolve()) },
}))

vi.mock("../../../src/contexts/BottomSheetContext", () => ({
  useBottomSheet: () => ({ setTabBarHidden: mocks.setTabBarHidden }),
}))

vi.mock("../../../src/platform/adapters", () => ({
  asyncStorageAdapter: { kind: "async-storage" },
}))

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://example.test/tx/${hash}`,
}))

vi.mock("../../../src/config", () => ({
  RELAYER_URL: "https://relayer.example",
}))

vi.mock("@obsidion/front-core", () => ({
  WithdrawalStorage: { get: vi.fn(() => ({ get: mocks.storeGet })) },
  WithdrawalTrackingService: { get: vi.fn(() => ({ retry: mocks.trackerRetry })) },
}))

vi.mock("../../../src/hooks/useWithdrawFlow", () => ({
  useWithdrawFlow: () => ({
    ...mocks.flowMethods,
    step: mocks.flowState.step,
    recipient: null,
    recipientAlias: "",
    recipientProvenance: "saved-recipient" as const,
    amount: "",
    tokenSymbol: "USDC",
    errorMessage: "",
    provingStage: "",
    provingElapsed: 0,
    l1TxHash: "",
    activeKey: null,
  }),
}))

const { setTabBarHidden, storeGet, trackerRetry, flowMethods, flowState } = mocks
const setFlowStep = (next: FlowStep) => {
  flowState.step = next
}

// ---- Subject under test ---------------------------------------------------

import { useWithdrawIntegration } from "../../../src/components/WithdrawFlow/useWithdrawIntegration"

const VALID_L1 = "0x1111111111111111111111111111111111111111"
// EIP-55 checksum of 0xabcdef0123456789abcdef0123456789abcdef01 per viem.
const VALID_L1_CHECKSUMMED = "0xabCDeF0123456789AbcdEf0123456789aBCDEF01"
const VALID_HASH = "0x" + "ab".repeat(32)
const INVALID_ADDRESS = "not-an-address"

const alertMock = vi.mocked(Alert.alert)
const linkingMock = vi.mocked(Linking.openURL)

beforeEach(() => {
  setFlowStep("idle")
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function render(balance = 100) {
  return renderHook(() => useWithdrawIntegration({ balance }))
}

// ---- Tests ----------------------------------------------------------------

describe("openForLinkedWallet", () => {
  it("alerts and leaves state untouched when the address is invalid", () => {
    const { result } = render()

    act(() => result.current.openForLinkedWallet({ address: INVALID_ADDRESS }))

    expect(alertMock).toHaveBeenCalledWith(
      "Invalid recipient",
      expect.stringContaining("L1"),
    )
    expect(result.current.onchainWithdrawVisible).toBe(false)
    expect(result.current.prefillAddress).toBe("")
    expect(flowMethods.reset).not.toHaveBeenCalled()
  })

  it("checksum-normalises the address, sets prefill, opens onchain withdraw", () => {
    const { result } = render()

    act(() =>
      result.current.openForLinkedWallet({
        address: VALID_L1_CHECKSUMMED.toLowerCase(),
        alias: "Rainbow",
      }),
    )

    expect(flowMethods.reset).toHaveBeenCalledOnce()
    expect(result.current.prefillAddress).toBe(VALID_L1_CHECKSUMMED)
    expect(result.current.prefillAlias).toBe("Rainbow")
    expect(result.current.prefillProvenance).toBe("deposit-attested")
    expect(result.current.onchainWithdrawVisible).toBe(true)
    expect(setTabBarHidden).toHaveBeenCalledWith(true)
  })
})

describe("openSendToL1", () => {
  it("clears prefill, resets flow, opens onchain withdraw", () => {
    const { result } = render()

    // First seed prefill via the linked-wallet path so we can confirm it's
    // wiped on the openSendToL1 entry.
    act(() => result.current.openForLinkedWallet({ address: VALID_L1, alias: "Bob" }))
    expect(result.current.prefillAddress).not.toBe("")

    act(() => result.current.openSendToL1())

    expect(result.current.prefillAddress).toBe("")
    expect(result.current.prefillAlias).toBe("")
    expect(result.current.prefillProvenance).toBe("deposit-attested")
    expect(result.current.onchainWithdrawVisible).toBe(true)
    // reset called twice — once from openForLinkedWallet, once from openSendToL1.
    expect(flowMethods.reset).toHaveBeenCalledTimes(2)
  })
})

describe("retry", () => {
  it("alerts when the underlying record has no l2TxHash yet", async () => {
    storeGet.mockReturnValue({ localId: "abc", l2TxHash: undefined })

    const { result } = render()
    await act(async () => {
      await result.current.retry("abc")
    })

    expect(alertMock).toHaveBeenCalledWith(
      "Can't retry yet",
      expect.stringContaining("mined"),
    )
    expect(trackerRetry).not.toHaveBeenCalled()
  })

  it("forwards the l2TxHash to the tracker on the happy path", async () => {
    storeGet.mockReturnValue({ localId: "abc", l2TxHash: VALID_HASH })

    const { result } = render()
    await act(async () => {
      await result.current.retry("abc")
    })

    expect(trackerRetry).toHaveBeenCalledWith(VALID_HASH)
  })

  it("alerts on tracker failure with the error message", async () => {
    storeGet.mockReturnValue({ localId: "abc", l2TxHash: VALID_HASH })
    trackerRetry.mockRejectedValueOnce(new Error("relayer down"))

    const { result } = render()
    await act(async () => {
      await result.current.retry("abc")
    })

    expect(alertMock).toHaveBeenCalledWith("Retry failed", "relayer down")
  })
})

describe("openExplorer", () => {
  it("opens the L1 explorer URL for the given hash", () => {
    const { result } = render()

    act(() => result.current.openExplorer(VALID_HASH))

    expect(linkingMock).toHaveBeenCalledWith(`https://example.test/tx/${VALID_HASH}`)
  })
})

describe("address-entry sheet", () => {
  it("dismiss closes the sheet without touching the flow", () => {
    const { result } = render()

    act(() => result.current.handleAddressSheetDismiss())

    expect(result.current.addressSheetVisible).toBe(false)
    expect(flowMethods.initiate).not.toHaveBeenCalled()
  })

  it("submit alerts and bails on invalid address", () => {
    const { result } = render()

    act(() =>
      result.current.handleAddressSheetSubmit({
        nativeEvent: { address: INVALID_ADDRESS, alias: "" },
      }),
    )

    expect(alertMock).toHaveBeenCalledWith(
      "Invalid address",
      expect.stringContaining("valid L1"),
    )
    expect(flowMethods.initiate).not.toHaveBeenCalled()
  })

  it("submit initiates flow with saved-recipient provenance and opens withdraw funds", () => {
    const { result } = render()

    act(() =>
      result.current.handleAddressSheetSubmit({
        nativeEvent: { address: VALID_L1, alias: "  Eve  " },
      }),
    )

    expect(flowMethods.initiate).toHaveBeenCalledWith({
      recipient: VALID_L1,
      recipientAlias: "Eve",
      recipientProvenance: "saved-recipient",
      tokenSymbol: "USDC",
    })
    expect(result.current.withdrawFundsVisible).toBe(true)
    expect(result.current.addressSheetVisible).toBe(false)
  })

  it("submit drops an empty alias to undefined", () => {
    const { result } = render()

    act(() =>
      result.current.handleAddressSheetSubmit({
        nativeEvent: { address: VALID_L1, alias: "   " },
      }),
    )

    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipientAlias: undefined }),
    )
  })
})

describe("handleOnchainWithdrawSubmit", () => {
  function submit(
    overrides: Partial<{
      address: string
      amount: string
      alias: string
      provenance: "deposit-attested" | "saved-recipient"
    }>,
    balance = 100,
  ) {
    const { result } = render(balance)
    act(() =>
      result.current.handleOnchainWithdrawSubmit({
        nativeEvent: {
          address: VALID_L1,
          amount: "10",
          alias: "Eve",
          provenance: "deposit-attested",
          ...overrides,
        },
      }),
    )
    return result
  }

  it("alerts on invalid address", () => {
    submit({ address: INVALID_ADDRESS })
    expect(alertMock).toHaveBeenCalledWith(
      "Invalid address",
      expect.stringContaining("valid L1"),
    )
    expect(flowMethods.initiate).not.toHaveBeenCalled()
  })

  it.each(["abc", "0", "-5", "NaN", ""])(
    "alerts on non-positive / non-numeric amount %s",
    (amount) => {
      submit({ amount })
      expect(alertMock).toHaveBeenCalledWith(
        "Invalid amount",
        expect.stringContaining("balance"),
      )
      expect(flowMethods.initiate).not.toHaveBeenCalled()
    },
  )

  it("alerts when amount exceeds the available balance", () => {
    submit({ amount: "150" }, /* balance */ 100)
    expect(alertMock).toHaveBeenCalledWith(
      "Invalid amount",
      expect.stringContaining("balance"),
    )
    expect(flowMethods.initiate).not.toHaveBeenCalled()
  })

  it("initiates flow, advances to confirm, opens withdraw funds, and clears prefill", () => {
    const { result } = render(500)

    // Seed prefill via openForLinkedWallet so we can verify it's cleared.
    act(() => result.current.openForLinkedWallet({ address: VALID_L1, alias: "Eve" }))
    expect(result.current.prefillAddress).not.toBe("")

    act(() =>
      result.current.handleOnchainWithdrawSubmit({
        nativeEvent: {
          address: VALID_L1,
          amount: "42.5",
          alias: "Eve",
          provenance: "deposit-attested",
        },
      }),
    )

    expect(flowMethods.initiate).toHaveBeenCalledWith({
      recipient: VALID_L1,
      recipientAlias: "Eve",
      recipientProvenance: "deposit-attested",
      tokenSymbol: "USDC",
    })
    expect(flowMethods.goToConfirm).toHaveBeenCalledWith("42.5")
    expect(result.current.onchainWithdrawVisible).toBe(false)
    expect(result.current.withdrawFundsVisible).toBe(true)
    expect(result.current.prefillAddress).toBe("")
  })

  it("checksum-normalises the recipient address", () => {
    const lowered = VALID_L1_CHECKSUMMED.toLowerCase()
    submit({ address: lowered, amount: "1" }, /* balance */ 100)

    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: VALID_L1_CHECKSUMMED }),
    )
  })

  it("forwards the chosen provenance through to initiate", () => {
    submit({ provenance: "saved-recipient" })
    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipientProvenance: "saved-recipient" }),
    )
  })
})

describe("handleOnchainWithdrawBack", () => {
  it("closes onchain withdraw, resets flow, clears prefill", () => {
    const { result } = render()

    act(() => result.current.openForLinkedWallet({ address: VALID_L1, alias: "Eve" }))
    expect(result.current.prefillAddress).not.toBe("")

    act(() => result.current.handleOnchainWithdrawBack())

    expect(result.current.onchainWithdrawVisible).toBe(false)
    expect(result.current.prefillAddress).toBe("")
    // openForLinkedWallet + handleOnchainWithdrawBack each reset.
    expect(flowMethods.reset).toHaveBeenCalledTimes(2)
  })
})

describe("withdraw-funds handlers", () => {
  it("handleWithdrawAmountEntered forwards to goToConfirm", () => {
    const { result } = render()

    act(() =>
      result.current.handleWithdrawAmountEntered({ nativeEvent: { amount: "12.34" } }),
    )

    expect(flowMethods.goToConfirm).toHaveBeenCalledWith("12.34")
  })

  it("handleWithdrawConfirm calls submit", () => {
    const { result } = render()

    act(() => result.current.handleWithdrawConfirm())

    expect(flowMethods.submit).toHaveBeenCalledOnce()
  })

  it("handleWithdrawBack closes the screen and resets the flow", () => {
    const { result } = render()

    act(() => result.current.handleWithdrawBack())

    expect(result.current.withdrawFundsVisible).toBe(false)
    expect(flowMethods.reset).toHaveBeenCalledOnce()
  })

  it("handleWithdrawDone closes the screen and resets the flow", () => {
    const { result } = render()

    act(() => result.current.handleWithdrawDone())

    expect(result.current.withdrawFundsVisible).toBe(false)
    expect(flowMethods.reset).toHaveBeenCalledOnce()
  })

  it("handleWithdrawRetry forwards to flow.retry", () => {
    const { result } = render()

    act(() => result.current.handleWithdrawRetry())

    expect(flowMethods.retry).toHaveBeenCalledOnce()
  })
})

describe("success auto-close effect", () => {
  it("closes withdraw funds and resets the flow when step transitions to 'success'", () => {
    const { result, rerender } = render()

    // Open the withdraw funds screen first so we can observe the close.
    act(() =>
      result.current.handleAddressSheetSubmit({
        nativeEvent: { address: VALID_L1, alias: "" },
      }),
    )
    expect(result.current.withdrawFundsVisible).toBe(true)

    // Flip the mocked flow's step and rerender to trigger the effect.
    setFlowStep("success")
    rerender()

    expect(result.current.withdrawFundsVisible).toBe(false)
    // The integration's `handleWithdrawDone` callback identity changes on
    // every render because `withdrawFlow` is a fresh object each call, so
    // the auto-close effect can re-fire across the resulting cascade. We
    // care that reset happened at least once and the screen closed.
    expect(flowMethods.reset).toHaveBeenCalled()
  })

  it("does not close while step is sending / confirm / failed", () => {
    const { result, rerender } = render()

    act(() =>
      result.current.handleAddressSheetSubmit({
        nativeEvent: { address: VALID_L1, alias: "" },
      }),
    )

    for (const step of ["amount", "confirm", "sending", "failed"] as const) {
      setFlowStep(step)
      rerender()
      expect(result.current.withdrawFundsVisible).toBe(true)
    }

    expect(flowMethods.reset).not.toHaveBeenCalled()
  })
})
