// @vitest-environment jsdom
/**
 * The chain-sync mount. Covers the coordinator start, the AppState background/active lifecycle,
 * and the unmount teardown (mirrors RegistrationResumeMount.test.tsx).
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
    readBalanceAssumingSynced: vi.fn(async () => 123n),
    fetchTokenInformation: vi.fn(async () => ({
      address: "0xToken",
      symbol: "DAI",
      decimals: 6,
    })),
  }
})

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: mocks.addEventListener },
}))

vi.mock("@obsidion/front-core", () => ({
  BalanceStorage: { get: vi.fn(() => ({})) },
  ContactStorage: { get: vi.fn(() => ({ getEntries: vi.fn(async () => []) })) },
  TransactionStorage: { get: vi.fn(() => ({})) },
  WithdrawalStorage: { get: vi.fn(() => ({})) },
  balanceScope: (network: string, account: string) => `${network}:${account}`,
  createTagForwardResolver: vi.fn(() => ({})),
  createWalletSyncSource: vi.fn(() => ({})),
  WalletSyncCoordinator: vi.fn().mockImplementation(function (this: unknown) {
    return {
      start: mocks.scannerStart,
      stop: mocks.scannerStop,
      tickNow: mocks.scannerTickNow,
    }
  }),
  useAssetContext: () => ({
    tokenService: {
      fetchTokenInformation: mocks.fetchTokenInformation,
      readBalanceAssumingSynced: mocks.readBalanceAssumingSynced,
      account: { getCompleteAddress: () => ({ toString: () => "0xComplete" }) },
    },
  }),
  useAccountContext: () => ({
    obsidionAccount: { getAddress: () => ({ toString: () => "0xAccount" }) },
  }),
  useAztecContext: () => ({
    rollupAddress: "rollup-1",
    obsidionWallet: { fake: "wallet" },
    currentNetwork: { type: "sandbox" },
  }),
}))

vi.mock("../../../src/profile/currentWalletIdentity", () => ({
  hydrateCurrentWalletIdentity: vi.fn(async () => ({ tag: "alice" })),
}))

vi.mock("../../../src/platform/oxide/registryTagResolution", () => ({
  resolveTagViaRegistry: vi.fn(),
}))

const { TransferScannerMount } = await import(
  "../../../src/backend/transactions/TransferScannerMount"
)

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
})

afterEach(() => {
  mocks.appStateListeners.clear()
})

describe("TransferScannerMount", () => {
  it("starts the coordinator once the account/wallet context resolves", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()

    expect(mocks.scannerStart).toHaveBeenCalledTimes(1)
    expect(mocks.scannerStart).toHaveBeenCalledWith({
      accountAddress: "0xAccount",
      accountTag: "alice",
      networkId: "rollup-1",
    })
  })

  it("stops the coordinator when the app backgrounds", async () => {
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    expect(mocks.appStateListeners.size).toBe(1)

    await notify("background")
    expect(mocks.scannerStop).toHaveBeenCalledTimes(1)
  })

  it("restarts the coordinator when the app returns to active", async () => {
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

  it("stops the coordinator and drops its AppState subscription on unmount", async () => {
    const { unmount } = render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()
    expect(mocks.appStateListeners.size).toBe(1)

    unmount()
    expect(mocks.scannerStop).toHaveBeenCalledTimes(1)
    expect(mocks.appStateListeners.size).toBe(0)
  })

  it("a nameless account still syncs, with the address as its display tag", async () => {
    const identity = await import("../../../src/profile/currentWalletIdentity")
    vi.mocked(identity.hydrateCurrentWalletIdentity).mockResolvedValueOnce({
      tag: "",
      handle: "",
      name: "You",
    })

    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()

    expect(mocks.scannerStart).toHaveBeenCalledWith(
      expect.objectContaining({ accountTag: "0xAccount" }),
    )
  })

  it("wires the balance scope, the read, and both store watches into the coordinator", async () => {
    const { WalletSyncCoordinator, createWalletSyncSource } = await import("@obsidion/front-core")
    render(<TransferScannerMount asyncStorage={asyncStorage} />)
    await settle()

    expect(createWalletSyncSource).toHaveBeenCalledWith({
      readBalance: expect.any(Function),
      wallet: { fake: "wallet" },
      tokenAddress: "0xToken",
      accountAddress: "0xAccount",
    })
    const sourceOptions = vi.mocked(createWalletSyncSource).mock.calls[0][0]
    await expect(sourceOptions.readBalance()).resolves.toBe(123n)
    expect(mocks.readBalanceAssumingSynced).toHaveBeenCalledTimes(1)

    expect(vi.mocked(WalletSyncCoordinator)).toHaveBeenCalledWith(
      expect.objectContaining({
        source: vi.mocked(createWalletSyncSource).mock.results[0].value,
        balance: expect.objectContaining({
          scope: "sandbox:0xComplete",
          tokenAddress: "0xToken",
        }),
        transactions: expect.anything(),
        withdrawals: expect.anything(),
      }),
    )
  })
})
