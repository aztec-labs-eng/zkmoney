import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { sepolia } from "viem/chains"

// ---------------------------------------------------------------------------
// Hoisted mock state. Each test resets these in `beforeEach`.
// ---------------------------------------------------------------------------

const {
  mockObsidionAccount,
  mockObsidionWallet,
  loadTeeSignerMock,
  getL1AddressesMock,
  setTeeSignerMock,
  setAccountMock,
  getCompleteAddressMock,
  getAddressMock,
} = vi.hoisted(() => ({
  mockObsidionAccount: {
    getAddress: () => ({
      toString: () => "0xobsidion-account",
      equals: (other: any) => other?.toString?.() === "0xobsidion-account",
    }),
    getCompleteAddress: () => ({ toString: () => "0xcomplete" }),
  } as any,
  mockObsidionWallet: {
    getAccounts: vi.fn(async () => [
      {
        item: {
          equals: (other: any) => other?.toString?.() === "0xobsidion-account",
        },
      },
    ]),
    pxe: { registerSender: vi.fn() },
    _id: "wallet",
  } as unknown,
  loadTeeSignerMock: vi.fn(),
  getL1AddressesMock: vi.fn(),
  setTeeSignerMock: vi.fn(),
  setAccountMock: vi.fn(),
  getCompleteAddressMock: vi.fn(),
  getAddressMock: vi.fn(),
}))

const FAKE_PORTAL = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3"

// Mock TokenService.create — returns a stub with `setTeeSigner` we can spy on.
const tokenServiceStub = {
  account: {
    getAddress: () => ({
      equals: (other: any) => other?.toString?.() === "0xobsidion-account",
    }),
    getCompleteAddress: () => ({ toString: () => "0xcomplete" }),
  },
  setAccount: setAccountMock,
  setTeeSigner: setTeeSignerMock,
  tokenAddress: undefined,
  getBalance: vi.fn(async () => 0n),
}

vi.mock("@obsidion/sdk", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
  return {
    ...actual,
    TokenService: {
      create: vi.fn(async () => tokenServiceStub),
    },
    ContractService: {
      getInstance: () => ({
        getL1Addresses: getL1AddressesMock,
        getContractAddress: vi.fn(async () => undefined),
      }),
    },
    loadTeeSigner: loadTeeSignerMock,
  }
})

vi.mock("src/contexts/useAccountContext", () => ({
  useAccountContext: () => ({ obsidionAccount: mockObsidionAccount }),
}))

vi.mock("src/contexts/useAztecContext", () => ({
  useAztecContext: () => ({ obsidionWallet: mockObsidionWallet }),
}))

vi.mock("src/core", async () => {
  const actual = await vi.importActual<typeof import("src/core")>("src/core")
  return {
    ...actual,
    TokenStorage: {
      get: () => ({
        getTokens: vi.fn(async () => []),
      }),
    },
    BalanceStorage: {
      get: () => ({
        getBalance: vi.fn(async () => 0n),
        updateBalance: vi.fn(async () => {}),
      }),
    },
    TransactionStorage: {
      get: () => ({
        getTransactions: vi.fn(async () => []),
      }),
    },
    WithdrawalStorage: {
      get: () => ({
        list: vi.fn(() => []),
        onListChanged: vi.fn(() => () => {}),
      }),
    },
    AccountStorage: {
      get: () => ({
        getAccount: vi.fn(async () => ({ completeAddress: "0xcomplete" })),
      }),
    },
    globalEventEmitter: {
      onTransactionsUpdated: vi.fn(),
      offTransactionsUpdated: vi.fn(),
      onIncomingTransfer: vi.fn(),
      offIncomingTransfer: vi.fn(),
    },
  }
})

vi.mock("src/utils", async () => {
  const actual = await vi.importActual<typeof import("src/utils")>("src/utils")
  return {
    ...actual,
    compAddrToAztecAddr: vi.fn(async (addr: string) => ({
      equals: (other: any) => other?.toString?.() === "0xcomplete",
      toString: () => "0xcomplete",
    })),
    ASSET_CONSTANTS: actual.ASSET_CONSTANTS,
  }
})

import { useAsset, type UseAssetOptions } from "../../src/hooks/useAsset"

function renderHook(options?: UseAssetOptions) {
  const result: { current: ReturnType<typeof useAsset> | null } = { current: null }
  const Wrapper = () => {
    result.current = useAsset(options)
    return null
  }
  const utils = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof useAsset> }, ...utils }
}

const FAKE_SIGNER = {
  publicKey: { x: 0n, y: 0n },
  ethAddress: { toString: () => "0xenclave-eth-addr" },
  encryptionPublicKey: {},
  signTokenOperation: vi.fn(),
  signExitFinalization: vi.fn(),
  signFrozenExitFinalization: vi.fn(),
  signForcedExitFinalization: vi.fn(),
} as any

describe("useAsset background-connect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getL1AddressesMock.mockResolvedValue({
      token: "0xtoken",
      portal: FAKE_PORTAL,
      factory: "0xfactory",
      resolver: "0xresolver",
    })
    loadTeeSignerMock.mockReset()
    setTeeSignerMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("does not call loadTeeSigner when teeEnclaveUrl is omitted (sandbox path)", async () => {
    const { result, unmount } = renderHook({
      initialTokensToLoad: ["USDC"],
      relayerUrl: "http://relayer",
      // teeEnclaveUrl / l1RpcUrl / l1Chain intentionally omitted
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    // Give the background effect a tick to run if it were going to.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(loadTeeSignerMock).not.toHaveBeenCalled()
    expect(setTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("calls loadTeeSigner and fans into TokenService when all three options are provided", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)

    const { result, unmount } = renderHook({
      initialTokensToLoad: ["USDC"],
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() => expect(loadTeeSignerMock).toHaveBeenCalled())

    expect(loadTeeSignerMock).toHaveBeenCalledWith(
      "http://enclave/rpc",
      FAKE_PORTAL,
      expect.any(Object), // viem client
    )
    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER))
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    unmount()
  })

  it("does not crash bootstrap when loadTeeSigner throws (catch path)", async () => {
    loadTeeSignerMock.mockRejectedValueOnce(new Error("PCR0 not approved"))
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("TEE signer connect failed"),
        expect.any(Error),
      ),
    )
    expect(setTeeSignerMock).not.toHaveBeenCalledWith(expect.objectContaining({ ethAddress: expect.anything() }))
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("does not crash bootstrap when getL1Addresses throws (catch path widens to full pipeline)", async () => {
    getL1AddressesMock.mockRejectedValueOnce(new Error("No L1 addresses found"))
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("TEE signer connect failed"),
        expect.any(Error),
      ),
    )
    expect(loadTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("logs a positive connect line with non-secret metadata on success", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    expect(logSpy).toHaveBeenCalledWith(
      "[useAsset] TEE signer connected",
      expect.objectContaining({
        ethAddress: "0xenclave-eth-addr",
        portalAddress: FAKE_PORTAL,
        chainId: sepolia.id,
      }),
    )
    unmount()
  })

  it("clears the previous tokenService's signer in effect cleanup on unmount", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER)

    unmount()

    // Cleanup should call setTeeSigner(undefined) to clear stale signer
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
  })
})
