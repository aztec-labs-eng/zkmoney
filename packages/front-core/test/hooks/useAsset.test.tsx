import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"

// ---------------------------------------------------------------------------
// Hoisted mock state. Each test resets these in `beforeEach`.
//
// The TEE connect is now source-driven: useAsset is environment-agnostic and
// simply drives whatever `TeeSignerSource` is injected (load / subscribe /
// refresh). The oxide-vs-sandbox decision lives in the source factories,
// covered separately in `teeSignerSource.test.ts`. These tests assert the
// hook's orchestration contract against a fake source.
// ---------------------------------------------------------------------------

const { mockObsidionAccount, mockObsidionWallet, setTeeSignerMock, setAccountMock } = vi.hoisted(
  () => ({
    mockObsidionAccount: {
      getAddress: () => ({
        toString: () => "0xobsidion-account",
        equals: (other: any) => other?.toString?.() === "0xobsidion-account",
      }),
      getCompleteAddress: () => ({ toString: () => "0xcomplete" }),
    } as any,
    mockObsidionWallet: {
      getAccounts: vi.fn(async () => [
        { item: { equals: (other: any) => other?.toString?.() === "0xobsidion-account" } },
      ]),
      pxe: { registerSender: vi.fn() },
      _id: "wallet",
    } as unknown,
    setTeeSignerMock: vi.fn(),
    setAccountMock: vi.fn(),
  }),
)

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
        getContractAddress: vi.fn(async () => undefined),
      }),
    },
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
    TokenStorage: { get: () => ({ getTokens: vi.fn(async () => []) }) },
    BalanceStorage: {
      get: () => ({ getBalance: vi.fn(async () => 0n), updateBalance: vi.fn(async () => {}) }),
    },
    TransactionStorage: { get: () => ({ getTransactions: vi.fn(async () => []) }) },
    WithdrawalStorage: { get: () => ({ list: vi.fn(() => []), onListChanged: vi.fn(() => () => {}) }) },
    AccountStorage: {
      get: () => ({ getAccount: vi.fn(async () => ({ completeAddress: "0xcomplete" })) }),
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
    compAddrToAztecAddr: vi.fn(async () => ({
      equals: (other: any) => other?.toString?.() === "0xcomplete",
      toString: () => "0xcomplete",
    })),
    ASSET_CONSTANTS: actual.ASSET_CONSTANTS,
  }
})

import { useAsset, type UseAssetOptions } from "../../src/hooks/useAsset"
import type { TeeSignerSource } from "../../src/tee/teeSignerSource"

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
  signWithdrawalFinalization: vi.fn(),
  signFrozenNotesRefundFinalization: vi.fn(),
  signFrozenDepositRefundFinalization: vi.fn(),
  signUnprocessedDepositRefundFinalization: vi.fn(),
} as any

/** Fake TeeSignerSource with an `emit()` hook to fire its subscribers. */
function makeFakeSource(overrides: Partial<TeeSignerSource> = {}) {
  const listeners = new Set<() => void>()
  const source = {
    label: "fake-source",
    load: vi.fn(async () => FAKE_SIGNER),
    subscribe: vi.fn((cb: () => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }),
    refresh: vi.fn(),
    ...overrides,
  } as TeeSignerSource & { load: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn> }
  return { source, emit: () => [...listeners].forEach((l) => l()) }
}

describe("useAsset background-connect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setTeeSignerMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("does not connect when no teeSignerSource is injected", async () => {
    const { source } = makeFakeSource()
    const { result, unmount } = renderHook({ initialTokensToLoad: ["USDC"] })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(source.load).not.toHaveBeenCalled()
    expect(setTeeSignerMock).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("loads the signer from the source and fans it into TokenService", async () => {
    const { source } = makeFakeSource()
    const { result, unmount } = renderHook({ initialTokensToLoad: ["USDC"], teeSignerSource: source })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    expect(source.load).toHaveBeenCalledTimes(1)
    expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER)
    unmount()
  })

  it("logs a positive connect line with the source label (non-secret)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
    const { source } = makeFakeSource()
    const { result, unmount } = renderHook({ teeSignerSource: source })

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    expect(logSpy).toHaveBeenCalledWith(
      "[useAsset] TEE signer connected",
      expect.objectContaining({ ethAddress: "0xenclave-eth-addr", source: "fake-source" }),
    )
    unmount()
  })

  it("treats a load() returning undefined as a benign skip (no signer, no refresh)", async () => {
    const { source } = makeFakeSource({ load: vi.fn(async () => undefined) })
    const { result, unmount } = renderHook({ teeSignerSource: source })

    await waitFor(() => expect(result.current.tokenService).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(setTeeSignerMock).not.toHaveBeenCalledWith(FAKE_SIGNER)
    expect((source as any).refresh).not.toHaveBeenCalled()
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("reconnects when the source's subscribe fires (e.g. a manifest roll)", async () => {
    const SIGNER_B = { ...FAKE_SIGNER, ethAddress: { toString: () => "0xenclave-B" } } as any
    const load = vi.fn(async () => FAKE_SIGNER)
    const { source, emit } = makeFakeSource({ load })

    const { result, unmount } = renderHook({ teeSignerSource: source })
    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))

    load.mockResolvedValueOnce(SIGNER_B)
    setTeeSignerMock.mockClear()
    await act(async () => {
      emit()
    })

    await waitFor(() => expect(result.current.teeSigner).toBe(SIGNER_B))
    // Old signer cleared before the reconnect landed.
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    expect(setTeeSignerMock).toHaveBeenCalledWith(SIGNER_B)
    expect(load).toHaveBeenCalledTimes(2)
    unmount()
  })

  it("asks the source to refresh on a load() failure; signer stays cleared", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { source } = makeFakeSource({ load: vi.fn(async () => Promise.reject(new Error("PCR0 not approved"))) })

    const { result, unmount } = renderHook({ teeSignerSource: source })

    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("TEE signer connect failed"),
        expect.any(Error),
      ),
    )
    await waitFor(() => expect((source as any).refresh).toHaveBeenCalledTimes(1))
    expect(result.current.teeSigner).toBeUndefined()
    unmount()
  })

  it("clears the signer and unsubscribes on unmount", async () => {
    const unsubscribe = vi.fn()
    const { source } = makeFakeSource({ subscribe: vi.fn(() => unsubscribe) })
    const { result, unmount } = renderHook({ teeSignerSource: source })

    await waitFor(() => expect(result.current.teeSigner).toBe(FAKE_SIGNER))
    expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER)

    unmount()

    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    expect(unsubscribe).toHaveBeenCalled()
  })

  it("does not write state for a stale connect that resolves after unmount", async () => {
    let resolveSigner: (s: any) => void = () => {}
    const deferred = new Promise((resolve) => {
      resolveSigner = resolve
    })
    const { source } = makeFakeSource({ load: vi.fn(() => deferred as Promise<any>) })

    const { unmount } = renderHook({ teeSignerSource: source })
    await waitFor(() => expect((source as any).load).toHaveBeenCalled())

    unmount()
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    setTeeSignerMock.mockClear()

    resolveSigner(FAKE_SIGNER)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(setTeeSignerMock).not.toHaveBeenCalled()
  })
})
