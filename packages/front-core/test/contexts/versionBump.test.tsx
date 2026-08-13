/**
 * ContractServiceProvider x version-bump dispatch - provider-MOUNTED branch matrix.
 *
 * The mocked no-arg getInstance() makes every case an ADOPTED instance (the v4-restore boot's
 * shape). Drives each VersionBump branch by fixing the bundled version (canonical = 2.5.5)
 * and varying the stored version returned by getVersion, then asserts what the
 * provider evicts and whether it commits the new version:
 *   - major     -> confirm evicts the WHOLE catalog, then bumps
 *   - patch     -> skipped on an adopted instance (immutable frozen documents; nothing to
 *                  reconcile) — no dialog, no fetch, no eviction, no bump
 *   - downgrade -> refuses to boot (surfaces a fatal error); no eviction, no bump
 *   - none      -> no dialog, no eviction, no bump
 *
 * Hermetic: aztec/storage contexts + ContractService are mocked; no real wallet.
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, waitFor, act } from "@testing-library/react"

const CANONICAL = "2.5.5"

const { fakeService, removeContractMock, setVersionMock, balanceClearMock, tokenClearMock, getVersionMock } =
  vi.hoisted(() => {
    const removeContractMock = vi.fn(async () => {})
    const setVersionMock = vi.fn(async () => {})
    const balanceClearMock = vi.fn(async () => {})
    const tokenClearMock = vi.fn(async () => {})
    const getVersionMock = vi.fn(async () => "2.5.5")
    const benignOxideClient = {
      getCurrentTuple: () => null,
      subscribe: () => () => {},
      initialize: async () => {},
      getResolutionState: () => ({ failureMode: null }),
    }
    const fakeService = {
      getOxideClient: () => benignOxideClient,
      getVersion: getVersionMock,
      removeContract: removeContractMock,
      setVersion: setVersionMock,
      getNetwork: () => "testnet",
      getRegistryContractAddress: vi.fn(async () => null),
      getL1Addresses: vi.fn(async () => ({})),
    }
    return { fakeService, removeContractMock, setVersionMock, balanceClearMock, tokenClearMock, getVersionMock }
  })

vi.mock("@obsidion/sdk", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
  return {
    ...actual,
    ContractService: { getInstance: () => fakeService, resetInstance: vi.fn() },
  }
})

vi.mock("src/core", async () => {
  const actual = await vi.importActual<typeof import("src/core")>("src/core")
  return {
    ...actual,
    NetworkStorage: { get: () => ({ getNetwork: vi.fn(async () => ({ type: "testnet" })) }) },
    BalanceStorage: { get: () => ({ clear: balanceClearMock }) },
    TokenStorage: { get: () => ({ clear: tokenClearMock }) },
  }
})

vi.mock("../../src/core/migration/generationRegistry", async () => {
  const actual = await vi.importActual<typeof import("../../src/core/migration/generationRegistry")>(
    "../../src/core/migration/generationRegistry",
  )
  return { ...actual, canonicalContractServiceVersion: () => CANONICAL }
})

// Return STABLE references. The provider's effects depend on `obsidionWallet` and
// `storageAdapter`; a fresh object each render makes those effects re-run every render,
// and the version-bump effect's setResetConfirmation({...}) then re-renders forever
// (render loop -> OOM). Production hooks return stable context values — mirror that by
// hoisting the objects out of the factory.
vi.mock("../../src/contexts/useAztecContext", () => {
  const value = { obsidionWallet: { _id: "wallet" }, currentNetwork: "testnet" }
  return { useAztecContext: () => value }
})

vi.mock("../../src/contexts/useStorageContext", () => {
  const value = { storageAdapter: { clear: vi.fn(async () => {}) } }
  return { useStorageContext: () => value }
})

import { DEFAULT_CONTRACTS_NAME } from "@obsidion/sdk"
import {
  ContractServiceProvider,
  useContractServiceContext,
} from "../../src/contexts/useContractServiceContext"

class Boundary extends React.Component<
  { children: React.ReactNode; onError: (e: Error) => void },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(e: Error) {
    this.props.onError(e)
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function mount() {
  const probe: { current: ReturnType<typeof useContractServiceContext> | null } = { current: null }
  const errors: Error[] = []
  const Probe = () => {
    probe.current = useContractServiceContext()
    return null
  }
  const utils = render(
    <Boundary onError={(e) => errors.push(e)}>
      <ContractServiceProvider storage={{} as any} options={{ useHardcodedArtifact: true } as any}>
        <Probe />
      </ContractServiceProvider>
    </Boundary>,
  )
  return { probe: probe as { current: ReturnType<typeof useContractServiceContext> }, errors, ...utils }
}

beforeEach(() => {
  vi.clearAllMocks()
  getVersionMock.mockResolvedValue(CANONICAL)
})

describe("version-bump dispatch", () => {
  it("major: confirm evicts the whole catalog, then commits the version", async () => {
    getVersionMock.mockResolvedValue("1.5.5") // major (index 0 differs)
    const { probe } = mount()
    await waitFor(() => {
      expect(probe.current.resetConfirmation.isOpen).toBe(true)
      expect(probe.current.resetConfirmation.type).toBe("major")
    })
    await act(async () => {
      await probe.current.handleResetConfirm()
    })
    for (const contract of DEFAULT_CONTRACTS_NAME) {
      expect(removeContractMock).toHaveBeenCalledWith(contract)
    }
    expect(removeContractMock).toHaveBeenCalledTimes(DEFAULT_CONTRACTS_NAME.length)
    expect(setVersionMock).toHaveBeenCalledTimes(1)
  })

  it("patch: an adopted instance skips reconciliation — no dialog, no eviction, no bump", async () => {
    getVersionMock.mockResolvedValue("2.5.4") // patch (index 2 differs)
    const { probe } = mount()
    // give the effects a tick to settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
    expect(removeContractMock).not.toHaveBeenCalled()
    expect(balanceClearMock).not.toHaveBeenCalled()
    expect(setVersionMock).not.toHaveBeenCalled()
  })

  it("downgrade: refuses to boot - no eviction, no version write", async () => {
    getVersionMock.mockResolvedValue("3.0.0") // downgrade (stored newer than bundled)
    const { errors } = mount()
    await waitFor(() => expect(errors.length).toBeGreaterThan(0))
    expect(errors[0].message).toMatch(/downgrade/i)
    expect(removeContractMock).not.toHaveBeenCalled()
    expect(setVersionMock).not.toHaveBeenCalled()
  })

  it("none: no dialog, no eviction, no version write", async () => {
    getVersionMock.mockResolvedValue(CANONICAL) // equal -> none
    const { probe } = mount()
    // give the effects a tick to settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
    expect(removeContractMock).not.toHaveBeenCalled()
    expect(setVersionMock).not.toHaveBeenCalled()
  })
})
