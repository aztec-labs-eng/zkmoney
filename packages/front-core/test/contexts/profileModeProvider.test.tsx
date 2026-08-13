/**
 * ContractServiceProvider × profile mode — provider-MOUNTED tests.
 *
 * Two jobs:
 *   1. Characterize the registry-mode behaviours the other context tests leave open — the patch
 *      bump's registry fetch and its address-driven contents, and the first-tuple anchor with
 *      nothing stored — so "registry mode is unchanged" is tested rather than asserted.
 *   2. Cover every profile-mode disposition: construction with no registry URL, the cross-boot
 *      reconciliation and the record it writes, the confirm path that must not call
 *      removeContract, the adopted-instance carve-out, and the boot failure that must reach the
 *      error boundary instead of becoming an unhandled rejection.
 *
 * Hermetic: ContractService, its oxide client, the storages and the aztec/storage contexts are
 * fakes. The fetch function throws, so any registry read fails the test that provokes it.
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, waitFor, act } from "@testing-library/react"

const {
  CANONICAL,
  REGISTRY_URL,
  ADDR,
  refs,
  env,
  oxideClient,
  storageContextValue,
  storageStore,
  getItemMock,
  setItemMock,
  adapterClearMock,
  getInstanceMock,
  registerContractMock,
  removeContractMock,
  setVersionMock,
  balanceClearMock,
  tokenClearMock,
  getL1AddressesMock,
  fetchMock,
} = vi.hoisted(() => {
  const CANONICAL = "2.5.5"
  const REGISTRY_URL = "https://registry.invalid/addresses"
  // Leading zero nibble keeps every fixture below the BN254 field modulus.
  const address = (nibble: string) => `0x0${nibble.repeat(63)}`
  const ADDR = {
    token: address("1"),
    rolledToken: address("2"),
    sponsorFPC: address("3"),
    paylinkDirect: address("4"),
    movedPaylinkDirect: address("5"),
    oidcKeyRegistry: address("6"),
  }

  // Assigned once the module's imports have evaluated — vi.hoisted runs before them.
  const refs = { toAddress: null as null | ((hex: string) => any) }

  const oxideClient = {
    tuple: null as any,
    listeners: new Set<(t: any) => void>(),
    failureMode: null as string | null,
    /** Set to a promise to hold initialize() open and make concurrent callers observable. */
    gate: null as Promise<void> | null,
    initializeCalls: 0,
    getCurrentTuple() {
      return this.tuple
    },
    subscribe(listener: (t: any) => void) {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
    async initialize() {
      this.initializeCalls += 1
      if (this.gate) await this.gate
    },
    getResolutionState() {
      return { failureMode: this.failureMode }
    },
    applyTuple(tuple: any) {
      this.tuple = tuple
      for (const listener of [...this.listeners]) listener(tuple)
    },
    reset() {
      this.tuple = null
      this.listeners.clear()
      this.failureMode = null
      this.gate = null
      this.initializeCalls = 0
    },
  }

  const registerContractMock = vi.fn(async () => {})
  const removeContractMock = vi.fn(async () => {})
  const setVersionMock = vi.fn(async () => {})
  const balanceClearMock = vi.fn(async () => {})
  const tokenClearMock = vi.fn(async () => {})
  const getL1AddressesMock = vi.fn(async () => ({
    token: "0xtok",
    portal: "0xportal",
    factory: "0xfac",
    resolver: "0xres",
  }))
  const fetchMock = vi.fn(async (_url: string) => new Response("{}"))

  const env = {
    network: "testnet" as string,
    storedVersion: CANONICAL,
    /** null = no manifest pointer for this environment. */
    client: null as any,
    /** Registry mode's persisted address map, and profile mode's registry-era baseline. */
    registryMap: new Map<string, string>(),
    registryArtifactHashes: {} as Record<string, string>,
    /** Preinstalled singleton — the v4 exit path's adoptInstance. */
    adopted: null as any,
    singleton: null as any,
    constructionArgs: [] as unknown[][],
  }

  const overlaidToken = () => (env.client?.getCurrentTuple()?.l2Token as string | undefined) ?? null

  /** Mirrors ContractService: profile answers from snapshot ∪ overlay, registry from storage. */
  const makeService = (options: any) => {
    const profile = options?.source === "profile"
    const snapshot: Record<string, string> = {}
    for (const [name, entry] of Object.entries((options?.config?.contracts ?? {}) as any)) {
      const address = (entry as any)?.address
      if (address) snapshot[name] = address
    }
    const raw = (contract: string) => (profile ? snapshot[contract] : env.registryMap.get(contract))
    return {
      getOxideClient: () => env.client,
      getNetwork: () => env.network,
      getVersion: async () => env.storedVersion,
      setVersion: setVersionMock,
      getFetchFunction: () => fetchMock,
      getAddressRegistryURL: () => REGISTRY_URL,
      getL1Addresses: getL1AddressesMock,
      registerContractWithName: registerContractMock,
      // Profile mode identifies a deployment by classId, so registry artifact hashes are absent.
      getArtifactHashForContract: async (contract: string) =>
        profile ? undefined : env.registryArtifactHashes[contract],
      // Pre-overlay: the snapshot row in profile mode, the stored row in registry mode.
      getRegistryContractAddress: async (contract: string) => {
        const address = raw(contract)
        return address ? refs.toAddress!(address) : undefined
      },
      getContractAddress: async (contract: string) => {
        const address =
          contract === "assertedToken" ? overlaidToken() ?? raw(contract) : raw(contract)
        return address ? refs.toAddress!(address) : undefined
      },
      removeContract: async (contract: string) => {
        if (profile) {
          throw new Error(
            "removeContract is unavailable in profile mode — addresses come from the config " +
              "snapshot, which only applyConfig replaces.",
          )
        }
        await removeContractMock(contract)
      },
    }
  }

  const getInstanceMock = vi.fn((...args: unknown[]) => {
    if (args.length === 0) {
      if (!env.singleton) throw new Error("First call to getInstance requires storage or network")
      return env.singleton
    }
    env.constructionArgs.push(args)
    env.singleton = makeService(args[4])
    return env.singleton
  })

  const storageStore = new Map<string, string>()
  const getItemMock = vi.fn(async (key: string) => storageStore.get(key) ?? null)
  const setItemMock = vi.fn(async (key: string, value: string) => {
    storageStore.set(key, value)
  })
  const adapterClearMock = vi.fn(async () => {
    storageStore.clear()
  })
  // Stable across renders: a fresh context value each render would restart the provider's effects.
  const storageContextValue = {
    storageAdapter: {
      getItem: getItemMock,
      setItem: setItemMock,
      removeItem: vi.fn(async () => {}),
      clear: adapterClearMock,
    },
  }

  return {
    CANONICAL,
    REGISTRY_URL,
    ADDR,
    refs,
    env,
    oxideClient,
    storageContextValue,
    storageStore,
    getItemMock,
    setItemMock,
    adapterClearMock,
    getInstanceMock,
    registerContractMock,
    removeContractMock,
    setVersionMock,
    balanceClearMock,
    tokenClearMock,
    getL1AddressesMock,
    fetchMock,
  }
})

vi.mock("@obsidion/sdk", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
  return {
    ...actual,
    ContractService: { getInstance: getInstanceMock, resetInstance: vi.fn() },
  }
})

vi.mock("src/core", async () => {
  const actual = await vi.importActual<typeof import("src/core")>("src/core")
  return {
    ...actual,
    NetworkStorage: { get: () => ({ getNetwork: async () => ({ type: env.network }) }) },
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

vi.mock("../../src/contexts/useAztecContext", () => {
  const value = {
    obsidionWallet: { _id: "wallet", node: { _id: "node" }, pxe: { _id: "pxe" } },
    currentNetwork: "testnet",
  }
  return { useAztecContext: () => value }
})

vi.mock("../../src/contexts/useStorageContext", () => ({
  useStorageContext: () => storageContextValue,
}))

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, DEFAULT_CONTRACTS_NAME, Network } from "@obsidion/sdk"
import {
  ContractServiceProvider,
  useContractServiceContext,
} from "../../src/contexts/useContractServiceContext"

refs.toAddress = (hex: string) => AztecAddress.fromStringUnsafe(hex)

const RECORD_KEY = "@obsidion/profile-addresses/last-seen/testnet"

const canonical = (hex: string) => AztecAddress.fromStringUnsafe(hex).toString()

const makeTuple = (overrides: Record<string, string> = {}) => ({
  version: "v4",
  gitSha: "abc",
  timestamp: "2026-06-01T00:00:00.000Z",
  portal: "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1",
  token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b",
  l2Token: ADDR.token,
  enclaveUrl: "http://enclave-A/rpc",
  pcr0: "f00",
  rollupVersion: "1",
  ...overrides,
})

const profileOptions = (
  contracts: Partial<Record<string, string>>,
  overrides: Record<string, unknown> = {},
) => ({
  useHardcodedArtifact: true,
  source: "profile",
  config: {
    network: env.network,
    contracts: Object.fromEntries(
      Object.entries(contracts).map(([name, address]) => [name, { address, classId: "0x01" }]),
    ),
    l1: { factory: "0xfac" },
    // Mirrors env.client: the pointer is what gives the service a manifest client.
    oxide: env.client ? { manifestUrl: "https://oxide.invalid/env.json", version: "v4" } : null,
  },
  ...overrides,
})

/** The snapshot most tests use: three snapshot-owned contracts, the token left to the manifest. */
const snapshotContracts = (overrides: Record<string, string> = {}) => ({
  [DEFAULT_CONTRACTS.sponsorFPC]: ADDR.sponsorFPC,
  [DEFAULT_CONTRACTS.paylinkDirect]: ADDR.paylinkDirect,
  [DEFAULT_CONTRACTS.oidcKeyRegistry]: ADDR.oidcKeyRegistry,
  ...overrides,
})

/** The same snapshot with one address moved — the change every diff test drives. */
const movedPaylinkOptions = () =>
  profileOptions(snapshotContracts({ [DEFAULT_CONTRACTS.paylinkDirect]: ADDR.movedPaylinkDirect }))

const storedRecord = (): Record<string, string> | null => {
  const raw = storageStore.get(RECORD_KEY)
  return raw ? JSON.parse(raw) : null
}

const recordWrites = () => setItemMock.mock.calls.filter(([key]) => key === RECORD_KEY)
const recordReads = () => getItemMock.mock.calls.filter(([key]) => key === RECORD_KEY)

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

const contractStorage = {
  getContractAddressMap: async () =>
    new Map(
      [...env.registryMap.entries()].map(([name, address]) => [name, refs.toAddress!(address)]),
    ),
}

function boot(options: Record<string, unknown>, { strict = false } = {}) {
  // A boot starts from whatever instance is already installed — normally none.
  env.singleton = env.adopted
  const probe: { current: ReturnType<typeof useContractServiceContext> | null } = { current: null }
  const errors: Error[] = []
  const Probe = () => {
    probe.current = useContractServiceContext()
    return null
  }
  const tree = (
    <Boundary onError={(e) => errors.push(e)}>
      <ContractServiceProvider storage={contractStorage as any} options={options as any}>
        <Probe />
      </ContractServiceProvider>
    </Boundary>
  )
  const utils = render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree)
  const current = probe as { current: ReturnType<typeof useContractServiceContext> }
  return { probe: current, errors, ...utils }
}

const settle = async (ms = 50) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  oxideClient.reset()
  storageStore.clear()
  env.network = "testnet"
  env.storedVersion = CANONICAL
  env.client = null
  env.registryMap = new Map()
  env.registryArtifactHashes = {}
  env.adopted = null
  env.singleton = null
  env.constructionArgs = []
  fetchMock.mockImplementation(async () => {
    throw new Error("no network in these tests")
  })
})

describe("registry mode (characterization — the fence profile mode must not move)", () => {
  it("patch bump fetches the registry and lists the contracts whose address moved", async () => {
    env.storedVersion = "2.5.4"
    env.registryMap.set(DEFAULT_CONTRACTS.paylinkDirect, ADDR.paylinkDirect)
    env.registryMap.set(DEFAULT_CONTRACTS.oidcKeyRegistry, ADDR.oidcKeyRegistry)
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            [CANONICAL]: {
              [DEFAULT_CONTRACTS.paylinkDirect]: {
                address: { testnet: ADDR.movedPaylinkDirect },
              },
              [DEFAULT_CONTRACTS.oidcKeyRegistry]: { address: { testnet: ADDR.oidcKeyRegistry } },
            },
          }),
        ),
    )

    const { probe } = boot({ useHardcodedArtifact: true })

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(fetchMock).toHaveBeenCalledWith(REGISTRY_URL)
    expect(probe.current.resetConfirmation.type).toBe("patch")
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
    // Registry mode records nothing: the persisted address map is its own anchor.
    expect(recordWrites()).toHaveLength(0)
  })

  it("first-tuple anchor: nothing stored for the token → no dialog", async () => {
    env.client = oxideClient
    oxideClient.tuple = makeTuple({ l2Token: ADDR.rolledToken })

    const { probe } = boot({ useHardcodedArtifact: true })

    await waitFor(() => expect(oxideClient.initializeCalls).toBeGreaterThan(0))
    await settle()
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
  })
})

describe("profile mode construction", () => {
  it("constructs from the snapshot with no registry URL, and never fetches", async () => {
    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.contractService).not.toBeNull())
    expect(env.constructionArgs).toHaveLength(1)
    // storage, node, pxe, network, options — and deliberately no positional registry URL.
    expect(env.constructionArgs[0]).toHaveLength(5)
    expect((env.constructionArgs[0][4] as any).source).toBe("profile")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("loads L1 addresses from the snapshot-backed service", async () => {
    const onL1AddressesLoaded = vi.fn()
    boot(profileOptions(snapshotContracts(), { onL1AddressesLoaded }))

    await waitFor(() =>
      expect(onL1AddressesLoaded).toHaveBeenCalledWith(
        expect.objectContaining({ factory: "0xfac" }),
      ),
    )
  })

  it("registers the sponsor FPC from the snapshot (initFPC is unchanged)", async () => {
    boot(profileOptions(snapshotContracts()))

    await waitFor(() =>
      expect(registerContractMock).toHaveBeenCalledWith(DEFAULT_CONTRACTS.sponsorFPC),
    )
  })

  it("a snapshot for another network surfaces through the error boundary", async () => {
    const options = profileOptions(snapshotContracts())
    ;(options.config as any).network = Network.SANDBOX

    const { errors } = boot(options)

    await waitFor(() => expect(errors).toHaveLength(1))
    expect(errors[0].message).toMatch(/snapshot is for network "sandbox".*wallet is on "testnet"/)
    expect(recordWrites()).toHaveLength(0)
  })

  it("a mainnet manifest incompatibility is still fatal in profile mode", async () => {
    env.network = Network.MAINNET
    env.client = oxideClient
    oxideClient.failureMode = "manifest-incompatible"

    const { errors } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(errors).toHaveLength(1))
    expect(errors[0].message).toMatch(/Mainnet oxide manifest is incompatible/)
  })
})

describe("profile-boot reconciliation", () => {
  it("fresh install: records what it resolved, no reset prompt", async () => {
    env.client = oxideClient
    oxideClient.tuple = makeTuple()

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(recordWrites()).toHaveLength(1))
    expect(storedRecord()).toEqual({
      [DEFAULT_CONTRACTS.assertedToken]: canonical(ADDR.token),
      [DEFAULT_CONTRACTS.sponsorFPC]: canonical(ADDR.sponsorFPC),
      [DEFAULT_CONTRACTS.paylinkDirect]: canonical(ADDR.paylinkDirect),
      [DEFAULT_CONTRACTS.oidcKeyRegistry]: canonical(ADDR.oidcKeyRegistry),
    })
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
  })

  it("a profile without an oxide pointer reconciles tuple-less", async () => {
    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(recordWrites()).toHaveLength(1))
    expect(storedRecord()).not.toHaveProperty(DEFAULT_CONTRACTS.assertedToken)
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
  })

  it("the cutover boot: no record but a populated registry-era map opens the reset", async () => {
    env.registryMap.set(DEFAULT_CONTRACTS.paylinkDirect, ADDR.movedPaylinkDirect)
    env.registryMap.set(DEFAULT_CONTRACTS.oidcKeyRegistry, ADDR.oidcKeyRegistry)

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.type).toBe("patch")
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
    // Nothing is recorded until the reset is accepted.
    expect(recordWrites()).toHaveLength(0)
  })

  it("waits for the tuple before recording anything, then records once it arrives", async () => {
    env.client = oxideClient // pointer present, manifest not yet fetched

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(oxideClient.initializeCalls).toBeGreaterThan(0))
    await settle()
    expect(recordWrites()).toHaveLength(0)
    expect(probe.current.resetConfirmation.isOpen).toBe(false)

    await act(async () => {
      oxideClient.applyTuple(makeTuple())
    })

    await waitFor(() => expect(recordWrites()).toHaveLength(1))
    expect(storedRecord()).toHaveProperty(DEFAULT_CONTRACTS.assertedToken, canonical(ADDR.token))
  })

  it("a token address that moved since the recorded boot opens the reset", async () => {
    env.client = oxideClient
    oxideClient.tuple = makeTuple({ l2Token: ADDR.rolledToken })
    storageStore.set(
      RECORD_KEY,
      JSON.stringify({
        [DEFAULT_CONTRACTS.assertedToken]: canonical(ADDR.token),
        [DEFAULT_CONTRACTS.sponsorFPC]: canonical(ADDR.sponsorFPC),
      }),
    )

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.assertedToken,
    ])
  })

  it("prompts on a snapshot change with no app-version bump", async () => {
    expect(env.storedVersion).toBe(CANONICAL) // no bump to hang the diff off
    storageStore.set(
      RECORD_KEY,
      JSON.stringify({ [DEFAULT_CONTRACTS.paylinkDirect]: canonical(ADDR.paylinkDirect) }),
    )

    const { probe } = boot(movedPaylinkOptions())

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
  })

  it("StrictMode double-mount plus a patch bump run one reconciliation", async () => {
    env.storedVersion = "2.5.4" // a second trigger for the same operation
    env.client = oxideClient
    oxideClient.tuple = makeTuple()
    let releaseInitialize: () => void = () => {}
    oxideClient.gate = new Promise<void>((resolve) => {
      releaseInitialize = resolve
    })
    storageStore.set(
      RECORD_KEY,
      JSON.stringify({ [DEFAULT_CONTRACTS.paylinkDirect]: canonical(ADDR.paylinkDirect) }),
    )

    const { probe } = boot(movedPaylinkOptions(), { strict: true })

    // Both triggers are now waiting on the same held-open operation.
    await settle()
    await act(async () => {
      releaseInitialize()
    })

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    await settle()
    expect(recordReads()).toHaveLength(1)
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
  })

  it("an adopted instance runs no profile machinery whatever the props say", async () => {
    env.adopted = {
      getOxideClient: () => null,
      getNetwork: () => env.network,
      getVersion: async () => CANONICAL,
      setVersion: setVersionMock,
      getContractAddress: async () => refs.toAddress!(ADDR.sponsorFPC),
      registerContractWithName: registerContractMock,
      getFetchFunction: () => fetchMock,
      getAddressRegistryURL: () => REGISTRY_URL,
    }

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.contractService).not.toBeNull())
    await settle()
    // initFPC only — no construction, no reconciliation, no record.
    expect(registerContractMock).toHaveBeenCalledWith(DEFAULT_CONTRACTS.sponsorFPC)
    expect(env.constructionArgs).toHaveLength(0)
    expect(recordReads()).toHaveLength(0)
    expect(recordWrites()).toHaveLength(0)
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
  })
})

describe("profile-mode reset confirmation", () => {
  const seedRecord = (overrides: Record<string, string> = {}) =>
    storageStore.set(
      RECORD_KEY,
      JSON.stringify({
        [DEFAULT_CONTRACTS.paylinkDirect]: canonical(ADDR.paylinkDirect),
        ...overrides,
      }),
    )

  it("confirming records the accepted addresses without calling removeContract", async () => {
    seedRecord()
    const { probe } = boot(movedPaylinkOptions())

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    await act(async () => {
      await probe.current.handleResetConfirm()
    })

    expect(removeContractMock).not.toHaveBeenCalled()
    expect(setVersionMock).toHaveBeenCalledWith(CANONICAL)
    expect(storedRecord()).toHaveProperty(
      DEFAULT_CONTRACTS.paylinkDirect,
      canonical(ADDR.movedPaylinkDirect),
    )
    expect(probe.current.resetConfirmation.isOpen).toBe(false)
  })

  it("confirming a moved token clears the balance and token caches", async () => {
    env.client = oxideClient
    oxideClient.tuple = makeTuple({ l2Token: ADDR.rolledToken })
    seedRecord({ [DEFAULT_CONTRACTS.assertedToken]: canonical(ADDR.token) })

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    await act(async () => {
      await probe.current.handleResetConfirm()
    })

    expect(balanceClearMock).toHaveBeenCalled()
    expect(tokenClearMock).toHaveBeenCalled()
    expect(removeContractMock).not.toHaveBeenCalled()
    expect(storedRecord()).toHaveProperty(
      DEFAULT_CONTRACTS.assertedToken,
      canonical(ADDR.rolledToken),
    )
  })

  it("declining leaves the record unwritten, so the next boot prompts again", async () => {
    seedRecord()
    const first = boot(movedPaylinkOptions())

    await waitFor(() => expect(first.probe.current.resetConfirmation.isOpen).toBe(true))
    act(() => {
      first.probe.current.handleResetCancel()
    })
    expect(recordWrites()).toHaveLength(0)
    first.unmount()

    const second = boot(movedPaylinkOptions())
    await waitFor(() => expect(second.probe.current.resetConfirmation.isOpen).toBe(true))
    expect(second.probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
  })

  it("an in-session env redeploy prompts and its confirmation records the new tuple", async () => {
    env.client = oxideClient
    oxideClient.tuple = makeTuple()
    seedRecord({ [DEFAULT_CONTRACTS.assertedToken]: canonical(ADDR.token) })

    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(recordWrites()).toHaveLength(1))
    expect(probe.current.resetConfirmation.isOpen).toBe(false)

    await act(async () => {
      oxideClient.applyTuple(
        makeTuple({ l2Token: ADDR.rolledToken, timestamp: "2026-06-02T00:00:00.000Z" }),
      )
    })

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.assertedToken,
    ])

    await act(async () => {
      await probe.current.handleResetConfirm()
    })
    expect(storedRecord()).toHaveProperty(
      DEFAULT_CONTRACTS.assertedToken,
      canonical(ADDR.rolledToken),
    )
  })
})

describe("profile mode version bumps", () => {
  it("major behaves as in registry mode: whole catalog, no fetch", async () => {
    env.storedVersion = "1.5.5"
    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.type).toBe("major")
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([...DEFAULT_CONTRACTS_NAME])
    expect(fetchMock).not.toHaveBeenCalled()

    await act(async () => {
      await probe.current.handleResetConfirm()
    })
    expect(removeContractMock).not.toHaveBeenCalled()
    expect(setVersionMock).toHaveBeenCalledWith(CANONICAL)
  })

  it("minor behaves as in registry mode: storage clear, no fetch", async () => {
    env.storedVersion = "2.4.5"
    const { probe } = boot(profileOptions(snapshotContracts()))

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(probe.current.resetConfirmation.type).toBe("minor")

    await act(async () => {
      await probe.current.handleResetConfirm()
    })
    expect(adapterClearMock).toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("patch defers to the reconciliation instead of fetching the registry", async () => {
    env.storedVersion = "2.5.4"
    storageStore.set(
      RECORD_KEY,
      JSON.stringify({ [DEFAULT_CONTRACTS.paylinkDirect]: canonical(ADDR.paylinkDirect) }),
    )

    const { probe } = boot(movedPaylinkOptions())

    await waitFor(() => expect(probe.current.resetConfirmation.isOpen).toBe(true))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(probe.current.resetConfirmation.contractsChanged).toEqual([
      DEFAULT_CONTRACTS.paylinkDirect,
    ])
  })
})
