import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"

// ---------------------------------------------------------------------------
// Focused U2b test: usePaylink AND usePaylinkEmail fan the
// AssetContext.teeSigner into their (separate) PaylinkService instances'
// setTeeSigner whenever it changes (including back to undefined to clear
// a stale signer after a config switch). usePaylinkEmail constructs its
// OWN PaylinkService, so it needs — and once shipped without — its own
// fan-in: paylink creation then died at submit with "[PaylinkService]
// TEE signer not wired" (2026-06 dev-tier device smoke).
//
// Mocks the construction path (so we don't spin up real PXE / storage)
// and asserts only the setTeeSigner fan-in behavior.
// ---------------------------------------------------------------------------

const {
  mockObsidionAccount,
  mockObsidionWallet,
  mockTokenService,
  setTeeSignerMock,
  paylinkRegistryCtx,
  assetCtx,
} = vi.hoisted(() => ({
  mockObsidionAccount: { getAddress: () => ({ toString: () => "0xacc" }) } as any,
  mockObsidionWallet: { _id: "wallet" } as unknown,
  mockTokenService: { _id: "tokenService" } as unknown,
  setTeeSignerMock: vi.fn(),
  paylinkRegistryCtx: {
    oidcKeyRegistryAddress: undefined,
    paylinkStorageUrl: "http://paylink-storage",
  },
  assetCtx: {
    tokenService: undefined as unknown,
    teeSigner: undefined as unknown,
    assets: [] as any[],
  },
}))

const { PaylinkServiceCtor, paylinkServiceStub } = vi.hoisted(() => {
  const setTeeSignerHoisted = vi.fn()
  const stub: any = { setTeeSigner: setTeeSignerHoisted }
  const ctor = vi.fn(() => stub)
  return {
    PaylinkServiceCtor: ctor,
    paylinkServiceStub: stub,
  }
})
// Wire the hoisted stub's setTeeSigner to the test-visible spy so assertions
// land on the same mock the production code calls into.
;(paylinkServiceStub as any).setTeeSigner = setTeeSignerMock

vi.mock("@obsidion/sdk", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
  return {
    ...actual,
    PaylinkService: PaylinkServiceCtor,
    ContractService: { getInstance: () => ({}) },
  }
})

vi.mock("src/core", async () => {
  const actual = await vi.importActual<typeof import("src/core")>("src/core")
  return {
    ...actual,
    TxLifecycleService: {
      getInstance: () => ({}),
    },
    TransactionStorage: { get: () => ({}) },
  }
})

vi.mock("src/contexts/useAccountContext", () => ({
  useAccountContext: () => ({ obsidionAccount: mockObsidionAccount }),
}))

vi.mock("src/contexts/useAztecContext", () => ({
  useAztecContext: () => ({ obsidionWallet: mockObsidionWallet }),
}))

vi.mock("src/contexts/useAssetContext", () => ({
  useAssetContext: () => assetCtx,
}))

vi.mock("src/contexts/usePaylinkRegistryContext", () => ({
  usePaylinkRegistryContext: () => paylinkRegistryCtx,
}))

import { usePaylink } from "../../src/hooks/usePaylink"
import { usePaylinkEmail } from "../../src/hooks/usePaylinkEmail"

function renderHook() {
  const result: { current: ReturnType<typeof usePaylink> | null } = { current: null }
  const Wrapper = () => {
    result.current = usePaylink()
    return null
  }
  const utils = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof usePaylink> }, ...utils }
}

function renderEmailHook() {
  const result: { current: ReturnType<typeof usePaylinkEmail> | null } = { current: null }
  const Wrapper = () => {
    result.current = usePaylinkEmail()
    return null
  }
  const utils = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof usePaylinkEmail> }, ...utils }
}

const FAKE_SIGNER_A = { _tag: "signer-A" } as any
const FAKE_SIGNER_B = { _tag: "signer-B" } as any

describe("usePaylink — TEE signer fan-in (U2b)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    PaylinkServiceCtor.mockReset()
    PaylinkServiceCtor.mockImplementation(() => paylinkServiceStub)
    // Re-attach the spy each test since clearAllMocks resets vi.fn instances.
    ;(paylinkServiceStub as any).setTeeSigner = setTeeSignerMock
    setTeeSignerMock.mockReset()
    assetCtx.tokenService = mockTokenService
    assetCtx.teeSigner = undefined
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("calls paylinkService.setTeeSigner(undefined) on initial render when no signer is wired (sandbox path)", async () => {
    assetCtx.teeSigner = undefined

    const { unmount } = renderHook()

    // Wait for the 100ms setTimeout inside initService to resolve.
    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalled(), { timeout: 500 })
    // Initial call should be with undefined (explicit clear / no-op for fresh services)
    expect(setTeeSignerMock).toHaveBeenCalledWith(undefined)
    unmount()
  })

  it("calls paylinkService.setTeeSigner(signer) when AssetContext.teeSigner resolves", async () => {
    assetCtx.teeSigner = FAKE_SIGNER_A

    const { unmount } = renderHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })
    unmount()
  })

  it("replaces the signer on a transition signerA → signerB (config switch)", async () => {
    assetCtx.teeSigner = FAKE_SIGNER_A
    const { result, rerender, unmount } = renderHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })

    // Simulate AssetContext.teeSigner changing to signerB.
    setTeeSignerMock.mockClear()
    assetCtx.teeSigner = FAKE_SIGNER_B
    rerender(React.createElement(() => (usePaylink(), null)))

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_B), {
      timeout: 500,
    })
    unmount()
  })

  it("clears the signer on a transition signerA → undefined (stale-clear)", async () => {
    assetCtx.teeSigner = FAKE_SIGNER_A
    const { rerender, unmount } = renderHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })

    setTeeSignerMock.mockClear()
    assetCtx.teeSigner = undefined
    rerender(React.createElement(() => (usePaylink(), null)))

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(undefined), {
      timeout: 500,
    })
    unmount()
  })
})

describe("usePaylinkEmail — TEE signer fan-in (regression: own PaylinkService instance)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    PaylinkServiceCtor.mockReset()
    PaylinkServiceCtor.mockImplementation(() => paylinkServiceStub)
    ;(paylinkServiceStub as any).setTeeSigner = setTeeSignerMock
    setTeeSignerMock.mockReset()
    assetCtx.tokenService = mockTokenService
    assetCtx.teeSigner = undefined
    // usePaylinkEmail gates service creation on a present registry address.
    paylinkRegistryCtx.oidcKeyRegistryAddress = "0xemailregistry" as any
  })

  afterEach(() => {
    paylinkRegistryCtx.oidcKeyRegistryAddress = undefined
    vi.restoreAllMocks()
  })

  it("calls setTeeSigner(signer) on its own service when AssetContext.teeSigner is wired", async () => {
    assetCtx.teeSigner = FAKE_SIGNER_A

    const { unmount } = renderEmailHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })
    unmount()
  })

  it("picks up a signer that resolves AFTER the service is created (boot-order race)", async () => {
    assetCtx.teeSigner = undefined
    const { rerender, unmount } = renderEmailHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(undefined), {
      timeout: 500,
    })

    setTeeSignerMock.mockClear()
    assetCtx.teeSigner = FAKE_SIGNER_A
    rerender(React.createElement(() => (usePaylinkEmail(), null)))

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })
    unmount()
  })

  it("clears the signer on a transition signerA → undefined (stale-clear)", async () => {
    assetCtx.teeSigner = FAKE_SIGNER_A
    const { rerender, unmount } = renderEmailHook()

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(FAKE_SIGNER_A), {
      timeout: 500,
    })

    setTeeSignerMock.mockClear()
    assetCtx.teeSigner = undefined
    rerender(React.createElement(() => (usePaylinkEmail(), null)))

    await waitFor(() => expect(setTeeSignerMock).toHaveBeenCalledWith(undefined), {
      timeout: 500,
    })
    unmount()
  })
})
