// @vitest-environment jsdom
/**
 * The chain-native incoming-transfer mount. Covers the mount-tick start, the AppState
 * background/active lifecycle, and the unmount teardown (mirrors RegistrationResumeMount.test.tsx).
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

const mocks = vi.hoisted(() => {
  const appStateListeners = new Set<(status: string) => void>()
  return {
    appStateListeners,
    addEventListener: vi.fn((_event: string, listener: (status: string) => void) => {
      appStateListeners.add(listener)
      return { remove: () => appStateListeners.delete(listener) }
    }),
    scannerStart: vi.fn(async () => undefined),
    scannerStop: vi.fn(),
    scannerTickNow: vi.fn(async () => undefined),
    fetchTokenInformation: vi.fn(async () => ({
      address: "0xToken",
      symbol: "DAI",
      decimals: 6,
    })),
    rebuildWithdrawals: vi.fn(async () => [] as unknown[]),
    trackerResumeAll: vi.fn(async () => undefined),
  }
})

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: mocks.addEventListener },
}))

vi.mock("@obsidion/sdk", () => ({
  createWithdrawEventSource: vi.fn(() => ({ kind: "withdraw-source" })),
}))

vi.mock("@obsidion/front-core", () => ({
  ContactStorage: { get: vi.fn(() => ({ getEntries: vi.fn(async () => []) })) },
  TransactionStorage: { get: vi.fn(() => ({})) },
  WithdrawalStorage: { get: vi.fn(() => ({ kind: "withdrawal-store" })) },
  WithdrawalTrackingService: { get: vi.fn(() => ({ resumeAll: mocks.trackerResumeAll })) },
  rebuildWithdrawals: mocks.rebuildWithdrawals,
  createTagForwardResolver: vi.fn(() => ({})),
  createTransferEventSource: vi.fn(() => ({})),
  TransferEventScanner: vi.fn().mockImplementation(function (this: unknown) {
    return {
      start: mocks.scannerStart,
      stop: mocks.scannerStop,
      tickNow: mocks.scannerTickNow,
    }
  }),
  useAssetContext: () => ({ tokenService: { fetchTokenInformation: mocks.fetchTokenInformation } }),
  useAccountContext: () => ({
    obsidionAccount: { getAddress: () => ({ toString: () => "0xAccount" }) },
  }),
  useAztecContext: () => ({ rollupAddress: "rollup-1", obsidionWallet: { fake: "wallet" } }),
}))

vi.mock("../../../src/profile/currentWalletIdentity", () => ({
  hydrateCurrentWalletIdentity: vi.fn(async () => ({ tag: "alice" })),
}))

vi.mock("../../../src/platform/oxide/registryTagResolution", () => ({
  resolveTagViaRegistry: vi.fn(),
}))

const { TransferScannerMount } =
  await import("../../../src/backend/transactions/TransferScannerMount")

/** Lets the mount's async start effect settle before assertions. */
const settle = () => act(async () => void (await Promise.resolve()))

const notify = (status: string) =>
  act(async () => {
    mocks.appStateListeners.forEach((listener) => listener(status))
    await Promise.resolve()
  })

const asyncStorage = {} as never

beforeEach(() => {
  mocks.appStateListeners.clear()
  vi.clearAllMocks()
  mocks.fetchTokenInformation.mockResolvedValue({ address: "0xToken", symbol: "DAI", decimals: 6 })
  mocks.rebuildWithdrawals.mockResolvedValue([])
})

afterEach(() => {
  mocks.appStateListeners.clear()
})

describe("TransferScannerMount", () => {
  it("starts the scanner once the account/wallet context resolves", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()

    expect(mocks.scannerStart).toHaveBeenCalledTimes(1)
    expect(mocks.scannerStart).toHaveBeenCalledWith({
      accountAddress: "0xAccount",
      accountTag: "alice",
      networkId: "rollup-1",
    })
  })

  it("stops the scanner when the app backgrounds", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    expect(mocks.appStateListeners.size).toBe(1)

    await notify("background")
    expect(mocks.scannerStop).toHaveBeenCalledTimes(1)
  })

  it("restarts the scanner when the app returns to active", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    mocks.scannerStart.mockClear()

    await notify("active")
    expect(mocks.scannerStart).toHaveBeenCalledTimes(1)
  })

  it("ignores an inactive transition (Control Center, call banners)", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    mocks.scannerStart.mockClear()
    mocks.scannerStop.mockClear()

    await notify("inactive")
    expect(mocks.scannerStart).not.toHaveBeenCalled()
    expect(mocks.scannerStop).not.toHaveBeenCalled()
  })

  it("stops the scanner and drops its AppState subscription on unmount", async () => {
    const { unmount } = render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    expect(mocks.appStateListeners.size).toBe(1)

    unmount()
    expect(mocks.scannerStop).toHaveBeenCalledTimes(1)
    expect(mocks.appStateListeners.size).toBe(0)
  })

  it("rebuilds the account's withdrawals from chain and re-arms the tracker", async () => {
    mocks.rebuildWithdrawals.mockResolvedValueOnce([{ localId: "w1" }])
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    await settle()

    expect(mocks.rebuildWithdrawals).toHaveBeenCalledWith({
      source: { kind: "withdraw-source" },
      store: { kind: "withdrawal-store" },
      tokenSymbol: "DAI",
    })
    expect(mocks.trackerResumeAll).toHaveBeenCalledTimes(1)
  })

  it("leaves the tracker alone when nothing was rebuilt", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    await settle()

    expect(mocks.rebuildWithdrawals).toHaveBeenCalledTimes(1)
    expect(mocks.trackerResumeAll).not.toHaveBeenCalled()
  })

  it("still starts the scanner when the withdrawal rescan fails", async () => {
    mocks.rebuildWithdrawals.mockRejectedValueOnce(new Error("pxe down"))
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    await settle()

    expect(mocks.scannerStart).toHaveBeenCalledTimes(1)
  })

  it("rescans withdrawals on pull-to-refresh after the transfer tick", async () => {
    const catchUp = await import("../../../src/backend/receiveCatchUp")
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    mocks.rebuildWithdrawals.mockClear()

    await act(() => catchUp.runReceiveCatchUp())

    expect(mocks.scannerTickNow).toHaveBeenCalledTimes(1)
    expect(mocks.rebuildWithdrawals).toHaveBeenCalledTimes(1)
  })

  it("never starts when there is no tag to scan under", async () => {
    const identity = await import("../../../src/profile/currentWalletIdentity")
    vi.mocked(identity.hydrateCurrentWalletIdentity).mockResolvedValueOnce({
      tag: "",
      handle: "",
      name: "You",
    })

    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()

    expect(mocks.scannerStart).not.toHaveBeenCalled()
  })
})
