/**
 * ContractServiceProvider × oxide tuple flow — provider-MOUNTED tests.
 *
 * These deliberately exercise the real provider (not a direct helper call):
 * the reset confirmation must open from the provider's own seed/subscription
 * wiring, because that is the only channel that can reach the private
 * `setResetConfirmation` state on a device.
 *
 * Covered (plan U4):
 *   - first-tuple reconciliation on the SEEDED value (tuple applied from
 *     cache before mount) — opens the reset confirmation with zero
 *     subscription events
 *   - first applied tuple post-mount (subscription, previous=null) mismatch
 *   - matching first tuple → no dialog
 *   - tuple-to-tuple portal / l2Token change → reset confirmation
 *   - enclaveUrl-only change → NO reset (useAsset's reconnect concern)
 *   - confirm → performPatchVersionBump machinery (storages cleared,
 *     contracts removed) and onL1AddressesLoaded re-invoked with the
 *     overlaid getL1Addresses result
 *   - no oxide client (sandbox) → nothing happens
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const {
  fakeOxideClient,
  oxideClientHolder,
  fakeService,
  balanceClearMock,
  tokenClearMock,
  removeContractMock,
  setVersionMock,
  getRegistryContractAddressMock,
  getL1AddressesMock,
} = vi.hoisted(() => {
  const fakeOxideClient = {
    tuple: null as any,
    listeners: new Set<(t: any) => void>(),
    initializeMock: undefined as any,
    getCurrentTuple() {
      return this.tuple
    },
    subscribe(listener: (t: any) => void) {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
    async initialize() {
      this.initializeMock?.()
    },
    applyTuple(tuple: any) {
      this.tuple = tuple
      for (const l of [...this.listeners]) l(tuple)
    },
    reset() {
      this.tuple = null
      this.listeners.clear()
    },
  }
  const balanceClearMock = vi.fn(async () => {})
  const tokenClearMock = vi.fn(async () => {})
  const removeContractMock = vi.fn(async () => {})
  const setVersionMock = vi.fn(async () => {})
  const getRegistryContractAddressMock = vi.fn()
  const getL1AddressesMock = vi.fn()
  const oxideClientHolder = { current: fakeOxideClient as any }
  const fakeService = {
    getOxideClient: () => oxideClientHolder.current,
    getRegistryContractAddress: getRegistryContractAddressMock,
    getL1Addresses: getL1AddressesMock,
    removeContract: removeContractMock,
    setVersion: setVersionMock,
    getVersion: vi.fn(async () => "0.0.1"),
    getNetwork: () => "testnet",
    getFetchFunction: () => async () => new Response("{}"),
    getAddressRegistryURL: () => "https://registry.invalid/addresses",
  }
  return {
    fakeOxideClient,
    oxideClientHolder,
    fakeService,
    balanceClearMock,
    tokenClearMock,
    removeContractMock,
    setVersionMock,
    getRegistryContractAddressMock,
    getL1AddressesMock,
  }
})

vi.mock("@obsidion/sdk", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
  return {
    ...actual,
    // The provider's init effect takes the existing-instance early-return
    // path, so initFPC / registry fetching never runs in these tests.
    ContractService: {
      getInstance: () => fakeService,
      resetInstance: vi.fn(),
    },
  }
})

vi.mock("src/core", async () => {
  const actual = await vi.importActual<typeof import("src/core")>("src/core")
  return {
    ...actual,
    NetworkStorage: {
      get: () => ({ getNetwork: vi.fn(async () => ({ type: "testnet" })) }),
    },
    BalanceStorage: { get: () => ({ clear: balanceClearMock }) },
    TokenStorage: { get: () => ({ clear: tokenClearMock }) },
  }
})

vi.mock("../../src/contexts/useAztecContext", () => ({
  useAztecContext: () => ({
    obsidionWallet: { _id: "wallet" },
    currentNetwork: "testnet",
  }),
}))

vi.mock("../../src/contexts/useStorageContext", () => ({
  useStorageContext: () => ({ storageAdapter: null }),
}))

import {
  ContractServiceProvider,
  useContractServiceContext,
} from "../../src/contexts/useContractServiceContext"

const STORED_L2 = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"
const ROLLED_L2 = "0x2222222222222222222222222222222222222222222222222222222222222222"
const PORTAL_A = "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1"
const PORTAL_B = "0x1111111111111111111111111111111111111111"

const makeTuple = (overrides: Record<string, string> = {}) =>
  Object.freeze({
    version: "v4",
    gitSha: "abc",
    timestamp: "2026-06-01T00:00:00.000Z",
    portal: PORTAL_A,
    token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b",
    l2Token: STORED_L2,
    enclaveUrl: "http://enclave-A/rpc",
    pcr0: "f00",
    rollupVersion: "1",
    ...overrides,
  })

function mountProvider(options: Record<string, unknown> = {}) {
  const probe: { current: ReturnType<typeof useContractServiceContext> | null } = {
    current: null,
  }
  const Probe = () => {
    probe.current = useContractServiceContext()
    return null
  }
  const utils = render(
    <ContractServiceProvider
      storage={{} as any}
      options={{ useHardcodedArtifact: true, useLocalArtifactForToken: true, ...options } as any}
    >
      <Probe />
    </ContractServiceProvider>,
  )
  return { probe: probe as { current: ReturnType<typeof useContractServiceContext> }, ...utils }
}

beforeEach(() => {
  vi.clearAllMocks()
  fakeOxideClient.reset()
  fakeOxideClient.initializeMock = vi.fn()
  oxideClientHolder.current = fakeOxideClient
  getRegistryContractAddressMock.mockResolvedValue(AztecAddress.fromString(STORED_L2))
  getL1AddressesMock.mockResolvedValue({
    token: "0xtok",
    portal: PORTAL_A,
    factory: "0xfac",
    resolver: "0xres",
  })
})

describe("ContractServiceProvider oxide reconciliation", () => {
  it("awaits initialize() at mount", async () => {
    const { unmount } = mountProvider()
    await waitFor(() => expect(fakeOxideClient.initializeMock).toHaveBeenCalled())
    unmount()
  })

  it("pre-mount cached tuple mismatching persisted addresses opens the reset with zero subscription events", async () => {
    // Tuple was applied from cache BEFORE the provider mounted (the
    // upgraded-install / dev→staging migration moment).
    fakeOxideClient.tuple = makeTuple({ l2Token: ROLLED_L2 })

    const { probe, unmount } = mountProvider()

    await waitFor(() => expect(probe.current?.resetConfirmation.isOpen).toBe(true))
    expect(probe.current?.resetConfirmation.type).toBe("patch")
    expect(probe.current?.resetConfirmation.contractsChanged).toEqual(
      expect.arrayContaining(["USDC", "assertedToken"]),
    )
    unmount()
  })

  it("matching first tuple → no reset dialog", async () => {
    fakeOxideClient.tuple = makeTuple() // l2Token === stored

    const { probe, unmount } = mountProvider()
    await waitFor(() => expect(fakeOxideClient.initializeMock).toHaveBeenCalled())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(probe.current?.resetConfirmation.isOpen).toBe(false)
    unmount()
  })

  it("first tuple applied post-mount (previous=null) mismatching persisted addresses opens the reset", async () => {
    const { probe, unmount } = mountProvider()
    await waitFor(() => expect(fakeOxideClient.initializeMock).toHaveBeenCalled())
    expect(probe.current?.resetConfirmation.isOpen).toBe(false)

    await act(async () => {
      fakeOxideClient.applyTuple(makeTuple({ l2Token: ROLLED_L2 }))
    })

    await waitFor(() => expect(probe.current?.resetConfirmation.isOpen).toBe(true))
    unmount()
  })

  it("tuple-to-tuple portal change opens the reset (env redeployed)", async () => {
    fakeOxideClient.tuple = makeTuple()
    const { probe, unmount } = mountProvider()
    await waitFor(() => expect(fakeOxideClient.initializeMock).toHaveBeenCalled())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(probe.current?.resetConfirmation.isOpen).toBe(false)

    await act(async () => {
      fakeOxideClient.applyTuple(
        makeTuple({ portal: PORTAL_B, timestamp: "2026-06-02T00:00:00.000Z" }),
      )
    })

    await waitFor(() => expect(probe.current?.resetConfirmation.isOpen).toBe(true))
    unmount()
  })

  it("enclaveUrl-only tuple change does NOT open the reset", async () => {
    fakeOxideClient.tuple = makeTuple()
    const { probe, unmount } = mountProvider()
    await waitFor(() => expect(fakeOxideClient.initializeMock).toHaveBeenCalled())

    await act(async () => {
      fakeOxideClient.applyTuple(
        makeTuple({ enclaveUrl: "http://enclave-B/rpc", timestamp: "2026-06-02T00:00:00.000Z" }),
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(probe.current?.resetConfirmation.isOpen).toBe(false)
    unmount()
  })

  it("confirm runs the patch-bump machinery and re-invokes onL1AddressesLoaded with overlaid values", async () => {
    fakeOxideClient.tuple = makeTuple({ l2Token: ROLLED_L2 })
    const onL1AddressesLoaded = vi.fn()
    const { probe, unmount } = mountProvider({ onL1AddressesLoaded })

    await waitFor(() => expect(probe.current?.resetConfirmation.isOpen).toBe(true))

    await act(async () => {
      await probe.current!.handleResetConfirm()
    })

    // performPatchVersionBump: storages cleared + stale contracts removed.
    expect(balanceClearMock).toHaveBeenCalled()
    expect(tokenClearMock).toHaveBeenCalled()
    expect(removeContractMock).toHaveBeenCalledWith("USDC")
    expect(removeContractMock).toHaveBeenCalledWith("assertedToken")
    expect(setVersionMock).toHaveBeenCalled()
    // Mobile's module-level L1 copy is refreshed with overlay-aware values.
    expect(onL1AddressesLoaded).toHaveBeenCalledWith(
      expect.objectContaining({ portal: PORTAL_A }),
    )
    expect(probe.current?.resetConfirmation.isOpen).toBe(false)
    unmount()
  })

  it("no oxide client (sandbox): no subscription, no reconciliation, no dialog", async () => {
    oxideClientHolder.current = null
    const { probe, unmount } = mountProvider()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(probe.current?.resetConfirmation.isOpen).toBe(false)
    expect(getRegistryContractAddressMock).not.toHaveBeenCalled()
    unmount()
  })
})
