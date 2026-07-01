/**
 * useWithdrawIntegration — covers the imperative API surface, onchain-withdraw
 * address validation branch, prefill lifecycle, and the withdraw-funds
 * handlers. Mocks the tracker, store, useWithdrawFlow, and react-native
 * primitives so the hook can run under jsdom in isolation.
 *
 * Amount/balance validation is NOT exercised here — the redesigned flow moved
 * it to the native amount screen (WithdrawFundsContentView.swift); the TS
 * `handleOnchainWithdrawSubmit` only validates the address now. The flow ends
 * `sending → detail` and closes via the user-driven `handleWithdrawDone` (no
 * auto-close-on-`success` effect remains), so done/close is covered by the
 * withdraw-funds handler tests rather than an effect block.
 */

import React from "react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"

// ---- Mocks ----------------------------------------------------------------
//
// vi.mock factories are hoisted to the top of the file, so any state they
// close over has to live inside a vi.hoisted block (also hoisted, but
// guaranteed to run before factories).

type FlowStep = "idle" | "amount" | "confirm" | "sending" | "detail" | "success" | "failed"

const mocks = vi.hoisted(() => {
  const alert = vi.fn()
  const openURL = vi.fn(() => Promise.resolve())
  const storeGet = vi.fn()
  const trackerRetry = vi.fn(() => Promise.resolve())
  const flowMethods = {
    initiate: vi.fn(),
    setAmount: vi.fn(),
    goToConfirm: vi.fn(),
    goToAmount: vi.fn(),
    startWithdraw: vi.fn(),
    submit: vi.fn(() => Promise.resolve()),
    retry: vi.fn(() => Promise.resolve()),
    reset: vi.fn(),
    cancel: vi.fn(() => Promise.resolve()),
  }
  const flowState = { step: "idle" as FlowStep }
  return { alert, openURL, storeGet, trackerRetry, flowMethods, flowState }
})

vi.mock("react-native", () => ({
  Alert: { alert: mocks.alert },
  Linking: { openURL: mocks.openURL },
}))

// The hook imports `useRouter` from expo-router (for external-wallet deep-link
// return routing). Without this mock, importing the hook pulls in expo-router's
// RN/JSX source, which Vitest can't parse ("Unexpected token '<'").
vi.mock("expo-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}))

// `useWalletConnect` transitively imports wallet/appkit.ts → the AppKit /
// @walletconnect/react-native-compat native stack, which can't resolve under
// Vitest. Stub the context to a stable "disconnected" state; these tests
// exercise the address-validation / prefill / withdraw-handler paths, not the
// WalletConnect connection lifecycle.
vi.mock("../../src/contexts/WalletConnectContext", () => ({
  useWalletConnect: () => ({
    connectionStatus: "disconnected",
    connectedAddress: null,
    connectedWalletId: null,
    connectedWalletName: null,
    connect: vi.fn(),
    disconnect: vi.fn(() => Promise.resolve()),
  }),
}))

vi.mock("../../src/platform/adapters", () => ({
  asyncStorageAdapter: { kind: "async-storage" },
}))

// handleOnchainWithdrawSubmit fire-and-forgets upsertSavedL1WalletContact (a
// best-effort contact-save side effect). It reaches into @obsidion/front-core
// (isZeroAddress / ContactStorage), which this file's front-core mock doesn't
// provide; stub it so the unawaited promise can't surface as an unhandled
// rejection (which would fail the run even with all assertions passing).
vi.mock("../../src/platform/bridge/l1WalletContacts", () => ({
  upsertSavedL1WalletContact: vi.fn(() => Promise.resolve()),
}))

vi.mock("../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://example.test/tx/${hash}`,
}))

vi.mock("../../src/config", () => ({
  RELAYER_URL: "https://relayer.example",
  RELAYER_HEADERS: {},
}))

vi.mock("@obsidion/front-core", () => ({
  WithdrawalStorage: { get: vi.fn(() => ({ get: mocks.storeGet })) },
  WithdrawalTrackingService: { get: vi.fn(() => ({ retry: mocks.trackerRetry })) },
}))

vi.mock("../../src/hooks/useWithdrawFlow", () => ({
  useWithdrawFlow: () => ({
    ...mocks.flowMethods,
    step: mocks.flowState.step,
    recipient: null,
    recipientAlias: "",
    recipientProvenance: "saved-recipient" as const,
    amount: "",
    tokenSymbol: "USDC",
    errorMessage: "",
    l1TxHash: "",
    activeKey: null,
  }),
}))

const { alert, openURL, storeGet, trackerRetry, flowMethods, flowState } = mocks
const setFlowStep = (next: FlowStep) => {
  flowState.step = next
}

// ---- Subject under test ---------------------------------------------------

let useWithdrawIntegration: any

beforeAll(async () => {
  ;({ useWithdrawIntegration } = await import(
    "../../src/components/WithdrawFlow/useWithdrawIntegration"
  ))
})

const VALID_L1 = "0x1111111111111111111111111111111111111111"
// EIP-55 checksum of 0xabcdef0123456789abcdef0123456789abcdef01 per viem.
const VALID_L1_CHECKSUMMED = "0xabCDeF0123456789AbcdEf0123456789aBCDEF01"
const VALID_HASH = "0x" + "ab".repeat(32)
const INVALID_ADDRESS = "not-an-address"

const alertMock = vi.mocked(alert)
const linkingMock = vi.mocked(openURL)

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

    expect(alertMock).toHaveBeenCalledWith("Invalid recipient", expect.stringContaining("L1"))
    expect(result.current.onchainWithdrawVisible).toBe(false)
    expect(result.current.prefillAddress).toBe("")
    expect(flowMethods.reset).not.toHaveBeenCalled()
  })

  it("checksum-normalises the address, sets prefill, opens onchain withdraw", async () => {
    const { result } = render()

    act(() =>
      result.current.openForLinkedWallet({
        address: VALID_L1_CHECKSUMMED.toLowerCase(),
        alias: "Rainbow",
      }),
    )

    // Prefill is applied synchronously; the `visible` flip is deferred to the
    // next animation frame (so the prefill props reach the native VM first),
    // so poll for it rather than asserting in the same tick.
    expect(flowMethods.reset).toHaveBeenCalledOnce()
    expect(result.current.prefillAddress).toBe(VALID_L1_CHECKSUMMED)
    expect(result.current.prefillAlias).toBe("Rainbow")
    expect(result.current.prefillProvenance).toBe("deposit-attested")
    await waitFor(() => expect(result.current.onchainWithdrawVisible).toBe(true))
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

    expect(alertMock).toHaveBeenCalledWith("Can't retry yet", expect.stringContaining("mined"))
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

describe("handleOnchainWithdrawSubmit", () => {
  // The redesigned handler is address-only: it validates the recipient,
  // initiates the flow (landing on the amount step), and opens WithdrawFunds.
  // No amount is carried here anymore — amount entry + balance validation live
  // on the native amount screen — so this handler never calls goToConfirm.
  function submit(
    overrides: Partial<{
      address: string
      alias: string
      provenance: "deposit-attested" | "saved-recipient"
    }> = {},
  ) {
    const { result } = render()
    act(() =>
      result.current.handleOnchainWithdrawSubmit({
        nativeEvent: {
          address: VALID_L1,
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
    expect(alertMock).toHaveBeenCalledWith("Invalid address", expect.stringContaining("valid L1"))
    expect(flowMethods.initiate).not.toHaveBeenCalled()
  })

  it("initiates flow, opens withdraw funds, and keeps the prefill", () => {
    const { result } = render()

    // Seed prefill via openForLinkedWallet so we can verify submit keeps it
    // (prefill is only cleared on back-out / fresh entry, not on submit — see
    // handleOnchainWithdrawSubmit's comment and handleOnchainWithdrawBack test).
    act(() => result.current.openForLinkedWallet({ address: VALID_L1, alias: "Eve" }))
    expect(result.current.prefillAddress).not.toBe("")

    act(() =>
      result.current.handleOnchainWithdrawSubmit({
        nativeEvent: {
          address: VALID_L1,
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
    // Address entry no longer advances to confirm — the amount step does.
    expect(flowMethods.goToConfirm).not.toHaveBeenCalled()
    expect(result.current.onchainWithdrawVisible).toBe(false)
    expect(result.current.withdrawFundsVisible).toBe(true)
    expect(result.current.prefillAddress).toBe(VALID_L1)
  })

  it("checksum-normalises the recipient address", () => {
    const lowered = VALID_L1_CHECKSUMMED.toLowerCase()
    submit({ address: lowered })

    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: VALID_L1_CHECKSUMMED }),
    )
  })

  it("drops an empty alias to undefined", () => {
    submit({ alias: "   " })
    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipientAlias: undefined }),
    )
  })

  it("trims a whitespace-padded alias before initiating", () => {
    submit({ alias: "  Eve  " })
    expect(flowMethods.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ recipientAlias: "Eve" }),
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

    act(() => result.current.handleWithdrawAmountEntered({ nativeEvent: { amount: "12.34" } }))

    expect(flowMethods.goToConfirm).toHaveBeenCalledWith("12.34")
  })

  it("handleWithdrawConfirm starts the burn pipeline via startWithdraw", () => {
    const { result } = render()

    act(() => result.current.handleWithdrawConfirm())

    // Confirm hands off to the burn pipeline via startWithdraw (the undo window
    // is now a SwiftUI-local countdown), not a bare submit().
    expect(flowMethods.startWithdraw).toHaveBeenCalledOnce()
    expect(flowMethods.submit).not.toHaveBeenCalled()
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
