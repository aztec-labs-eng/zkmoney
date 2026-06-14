import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { sepolia } from "viem/chains"

// ---------------------------------------------------------------------------
// Hoisted mock state. Each test resets these in `beforeEach`.
//
// The TEE connect is tuple-driven: useAsset reads the oxide env-registry
// tuple from ContractService.getInstance().getOxideClient() (seed +
// subscription) and takes BOTH portal and enclaveUrl from that one snapshot.
// `fakeOxideClient` is a minimal stand-in with a test-controlled
// `applyTuple()` to simulate the client applying a new manifest tuple.
// ---------------------------------------------------------------------------

const {
  mockObsidionAccount,
  mockObsidionWallet,
  loadTeeSignerMock,
  getL1AddressesMock,
  setTeeSignerMock,
  setAccountMock,
  fakeOxideClient,
  oxideClientHolder,
} = vi.hoisted(() => {
  const fakeOxideClient = {
    tuple: null as any,
    listeners: new Set<(t: any) => void>(),
    getCurrentTuple() {
      return this.tuple
    },
    subscribe(listener: (t: any) => void) {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
    refresh: undefined as any, // assigned a fresh vi.fn() in beforeEach
    initialize: undefined as any,
    applyTuple(tuple: any) {
      this.tuple = tuple
      for (const l of [...this.listeners]) l(tuple)
    },
    reset() {
      this.tuple = null
      this.listeners.clear()
    },
  }
  return {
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
    fakeOxideClient,
    // Indirection so individual tests can swap in `null` (sandbox: no
    // manifest for the environment → no client).
    oxideClientHolder: { current: fakeOxideClient as any },
  }
})

const FAKE_PORTAL = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3"
const FAKE_ENCLAVE_URL = "http://enclave/rpc"
const FAKE_L2_TOKEN = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"

const makeTuple = (overrides: Record<string, string> = {}) =>
  Object.freeze({
    version: "v4",
    gitSha: "abc123",
    timestamp: "2026-06-01T00:00:00.000Z",
    portal: FAKE_PORTAL,
    token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b",
    l2Token: FAKE_L2_TOKEN,
    enclaveUrl: FAKE_ENCLAVE_URL,
    pcr0: "f00",
    rollupVersion: "1",
    ...overrides,
  })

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
        getOxideClient: () => oxideClientHolder.current,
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

const L1_OPTS = { l1RpcUrl: "http://l1.rpc", l1Chain: sepolia }

describe("useAsset background-connect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakeOxideClient.reset()
    fakeOxideClient.refresh = vi.fn(async () => {})
    fakeOxideClient.initialize = vi.fn(async () => {})
    oxideClientHolder.current = fakeOxideClient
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

  it("does not call loadTeeSigner when the environment has no oxide client (sandbox path)", async () => {
    oxideClientHolder.current = null

    const { result, unmount } = renderHook({
      initialTokensToLoad: ["USDC"],
      relayerUrl: "http://relayer",
      ...L1_OPTS,
    })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(loadTeeSignerMock).not.toHaveBeenCalled()
    expect(setTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("does not connect while no tuple is available (manifest down, no cache)", async () => {
    // Client exists but holds no tuple — degraded boot.
    const { result, unmount } = renderHook(L1_OPTS)

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(loadTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("connects with portal AND enclaveUrl from the same tuple snapshot", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)
    fakeOxideClient.tuple = makeTuple()

    const { result, unmount } = renderHook({ initialTokensToLoad: ["USDC"], ...L1_OPTS })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() => expect(loadTeeSignerMock).toHaveBeenCalled())

    expect(loadTeeSignerMock).toHaveBeenCalledWith(
      FAKE_ENCLAVE_URL,
      FAKE_PORTAL,
      expect.any(Object), // viem client
    )
    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER))
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    unmount()
  })

  it("a tuple applied AFTER mount triggers the connect via the subscription", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)

    const { result, unmount } = renderHook(L1_OPTS)
    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    expect(loadTeeSignerMock).not.toHaveBeenCalled()

    // The client applies its first tuple (e.g. boot retry succeeded).
    await act(async () => {
      fakeOxideClient.applyTuple(makeTuple())
    })

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    expect(loadTeeSignerMock).toHaveBeenCalledWith(FAKE_ENCLAVE_URL, FAKE_PORTAL, expect.any(Object))
    unmount()
  })

  it("enclaveUrl-only tuple change refires the effect: old signer cleared, reconnect with new URL", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)
    fakeOxideClient.tuple = makeTuple()

    const { result, unmount } = renderHook(L1_OPTS)
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    const SIGNER_B = { ...FAKE_SIGNER, ethAddress: { toString: () => "0xenclave-B" } } as any
    loadTeeSignerMock.mockResolvedValueOnce(SIGNER_B)
    setTeeSignerMock.mockClear()

    await act(async () => {
      fakeOxideClient.applyTuple(
        makeTuple({ enclaveUrl: "http://enclave-B/rpc", timestamp: "2026-06-02T00:00:00.000Z" }),
      )
    })

    await waitFor(() => expect(result.current.teeSigner).toBe(SIGNER_B))
    // Cleanup cleared the old signer before the new connect landed.
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    expect(setTeeSignerMock).toHaveBeenCalledWith(SIGNER_B)
    expect(loadTeeSignerMock).toHaveBeenLastCalledWith(
      "http://enclave-B/rpc",
      FAKE_PORTAL,
      expect.any(Object),
    )
    unmount()
  })

  it("connect failure requests ONE client refresh (no retry loop); unchanged tuple → no refire", async () => {
    loadTeeSignerMock.mockRejectedValueOnce(new Error("PCR0 not approved"))
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    fakeOxideClient.tuple = makeTuple()

    const { result, unmount } = renderHook(L1_OPTS)

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("TEE signer connect failed"),
        expect.any(Error),
      ),
    )
    await waitFor(() => expect(fakeOxideClient.refresh).toHaveBeenCalledTimes(1))
    // Refresh did not change the tuple → exactly one connect attempt.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(loadTeeSignerMock).toHaveBeenCalledTimes(1)
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("logs a positive connect line with non-secret metadata on success", async () => {
    loadTeeSignerMock.mockResolvedValueOnce(FAKE_SIGNER)
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
    fakeOxideClient.tuple = makeTuple()

    const { result, unmount } = renderHook(L1_OPTS)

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
    fakeOxideClient.tuple = makeTuple()

    const { result, unmount } = renderHook(L1_OPTS)

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER)

    unmount()

    // Cleanup should call setTeeSigner(undefined) to clear stale signer
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
  })

  it("does not write state for a stale connect that resolves after unmount (cancelled-flag guard)", async () => {
    let resolveSigner: (s: any) => void = () => {}
    const deferred = new Promise((resolve) => {
      resolveSigner = resolve
    })
    loadTeeSignerMock.mockReturnValueOnce(deferred)
    fakeOxideClient.tuple = makeTuple()

    const { unmount } = renderHook(L1_OPTS)

    await waitFor(() => expect(loadTeeSignerMock).toHaveBeenCalled())

    unmount()
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    setTeeSignerMock.mockClear()

    resolveSigner(FAKE_SIGNER)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(setTeeSignerMock).not.toHaveBeenCalled()
  })

  it("skips the connect when the tuple carries a malformed portal (defensive guard)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    fakeOxideClient.tuple = makeTuple({ portal: "" })

    const { result, unmount } = renderHook(L1_OPTS)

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
