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
  signFrozenNotesEscapeDoorFinalization: vi.fn(),
  signFrozenMessageEscapeDoorFinalization: vi.fn(),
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

  it("does not write state for a stale connect that resolves after unmount (cancelled-flag guard)", async () => {
    // Defer the connect promise so we can resolve it AFTER unmount.
    let resolveSigner: (s: any) => void = () => {}
    const deferred = new Promise((resolve) => {
      resolveSigner = resolve
    })
    loadTeeSignerMock.mockReturnValueOnce(deferred)

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    // Wait until the connect is actually in flight.
    await waitFor(() => expect(loadTeeSignerMock).toHaveBeenCalled())

    // Unmount before the connect resolves. Cleanup sets cancelled=true
    // and calls tokenService.setTeeSigner(undefined).
    unmount()
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    setTeeSignerMock.mockClear()

    // Resolve the connect AFTER unmount. The cancelled-flag guard at the
    // top of the .then-branch must skip both setTeeSignerState and the
    // tokenService.setTeeSigner(signer) write.
    resolveSigner(FAKE_SIGNER)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    // The stale signer must NOT have been written to the (now-unmounted)
    // service. The only setTeeSigner call observed should be the
    // cleanup's undefined-clear which we already asserted above.
    expect(setTeeSignerMock).not.toHaveBeenCalled()
  })

  it("clears state on a config switch and only the new signer lands (stale-clear race)", async () => {
    // First mount with config A → signer A lands.
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)
    const { result, rerender, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave-A/rpc",
      l1RpcUrl: "http://l1-A.rpc",
      l1Chain: sepolia,
    })
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    // Switch config: new enclave URL → effect re-runs. Stale-clear:
    // setTeeSignerState(undefined) at effect start; cleanup runs the
    // OLD effect's setTeeSigner(undefined).
    const SIGNER_B = { ...FAKE_SIGNER, ethAddress: { toString: () => "0xenclave-B" } } as any
    loadTeeSignerMock.mockResolvedValueOnce(SIGNER_B)
    setTeeSignerMock.mockClear()
    rerender(
      React.createElement(() => {
        result.current = useAsset({
          teeEnclaveUrl: "http://enclave-B/rpc",
          l1RpcUrl: "http://l1-B.rpc",
          l1Chain: sepolia,
        })
        return null
      }),
    )

    // The new connect resolves → SIGNER_B should land.
    await waitFor(() => expect(result.current.teeSigner).toBe(SIGNER_B))
    // Both the cleanup clear AND the new signer write should have fired.
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    expect(setTeeSignerMock).toHaveBeenCalledWith(SIGNER_B)
    // Critically: SIGNER (the original A) was never re-applied.
    expect(setTeeSignerMock).not.toHaveBeenCalledWith(FAKE_SIGNER)
    unmount()
  })

  it("skips the connect when getL1Addresses returns an empty portal (defensive guard)", async () => {
    getL1AddressesMock.mockResolvedValueOnce({
      token: "0xtoken",
      portal: "", // intentional malformed slot
      factory: "0xfactory",
      resolver: "0xresolver",
    })
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    const { result, unmount } = renderHook({
      teeEnclaveUrl: "http://enclave/rpc",
      l1RpcUrl: "http://l1.rpc",
      l1Chain: sepolia,
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("portal address missing or malformed"),
        expect.objectContaining({ portal: "" }),
      ),
    )
    expect(loadTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })
})
