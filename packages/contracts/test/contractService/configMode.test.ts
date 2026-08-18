/**
 * ContractService config-snapshot mode — unit tests.
 *
 * Profile mode answers every address read from a snapshot the composition root hands in, so the
 * things worth pinning are:
 *   - all reads are network-free, and the three address views (name lookup, enumeration, reverse
 *     lookup) agree even for oxide-owned contracts the snapshot deliberately omits
 *   - the shared accessors degrade honestly: metadata from the snapshot, L1 down to the
 *     factory, artifact hashes gone
 *   - the snapshot has exactly one writer, so the address mutators throw and the blanket cache
 *     clears cannot erase it
 *   - applyConfig is serialized and swaps last, so a failure leaves the previous config in force
 *   - `source` is required and the oxide overlay is an independent knob
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, resolve } from "path"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  Network,
} from "../../src"
import type { ContractServiceConfig, FetchFunction, OxideEnvProfile } from "@obsidion/core/types"
import type { PXE } from "@aztec/pxe/client/lazy"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const __dirname = dirname(fileURLToPath(import.meta.url))

const MANIFEST_URL = "https://manifest.invalid/dev.json"
const manifestFixture = JSON.parse(
  readFileSync(resolve(__dirname, "../oxide/fixtures/manifest.json"), "utf-8"),
)
const MANIFEST_L2_TOKEN = manifestFixture.versions.v4.current.l2Token as string
const OXIDE: OxideEnvProfile = { manifestUrl: MANIFEST_URL, version: "v4" }

const hex = (n: number, bytes: number) => "0x" + n.toString(16).padStart(bytes * 2, "0")
const l2 = (n: number) => hex(n, 32)
const l1 = (n: number) => hex(n, 20)

const FACTORY = l1(0xfac)
const SPONSOR = l2(0x51)
const CLAIM = l2(0x52)
const POLICY = { maxFeeBps: 30 }

const manifestFetch: FetchFunction = async (url) => {
  if (String(url) !== MANIFEST_URL) throw new Error(`unexpected fetch: ${url}`)
  return new Response(JSON.stringify(manifestFixture), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}

const noFetch: FetchFunction = async (url) => {
  throw new Error(`profile mode must not fetch (${url})`)
}

function makeConfig(overrides: Partial<ContractServiceConfig> = {}): ContractServiceConfig {
  return {
    network: Network.TESTNET,
    contracts: {
      [DEFAULT_CONTRACTS.sponsorFPC]: { address: SPONSOR, classId: l2(1) },
      [DEFAULT_CONTRACTS.claimFpc]: {
        // Fresh per call: a test that mutates its snapshot must not reach into another's.
        address: CLAIM,
        classId: l2(2),
        meta: { policyManifest: { ...POLICY } },
      },
      // Class-only: the profile knows what it is without knowing where it is.
      [DEFAULT_CONTRACTS.paylinkDirect]: { classId: l2(3) },
    },
    l1: { factory: FACTORY },
    oxide: null,
    ...overrides,
  }
}

/** Storage that reports whether the oxide client reached for its persisted tuple. */
class TupleCacheProbeStorage extends NodeContractServiceStorage {
  public readonly tupleCacheReads = vi.fn()

  async getOxideTupleCache() {
    this.tupleCacheReads()
    return null
  }

  async setOxideTupleCache() {}
}

/** A PXE that has never heard of any address — enough to reach the terminal artifact errors. */
const emptyPxe = { getContractInstance: async () => undefined } as unknown as PXE

function makeService(
  config: ContractServiceConfig,
  opts: {
    fetchFunction?: FetchFunction
    storage?: NodeContractServiceStorage
    pxe?: PXE
  } = {},
) {
  const storage =
    opts.storage ?? new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, config.network)
  const service = ContractService.getInstance(storage, undefined, opts.pxe, config.network, {
    useHardcodedArtifact: true,
    fetchFunction: opts.fetchFunction ?? noFetch,
    source: "profile",
    config,
  })
  return { service, storage }
}

beforeEach(() => ContractService.resetInstance())
afterEach(() => ContractService.resetInstance())

describe("ContractService profile mode — reads", () => {
  it("answers addresses and L1 from the snapshot without touching the network", async () => {
    const { service } = makeService(makeConfig())

    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      SPONSOR,
    )
    const all = (await service.getContractAddresses()).map((a) => a.toString())
    expect(all).toEqual([SPONSOR, CLAIM])
    expect((await service.getL1Addresses()).factory).toBe(FACTORY)
  })

  it("leaves a class-only contract addressless rather than inventing one", async () => {
    const { service } = makeService(makeConfig())
    expect(await service.getContractAddress(DEFAULT_CONTRACTS.paylinkDirect)).toBeUndefined()
  })

  it("serves per-contract metadata from the snapshot", async () => {
    const { service } = makeService(makeConfig())
    const meta = await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)
    expect(meta?.policyManifest).toEqual(POLICY)
    expect(await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.sponsorFPC)).toBeUndefined()
  })

  it("reports no artifact hash — a snapshot identifies a deployment by class", async () => {
    const { service } = makeService(makeConfig())
    expect(await service.getArtifactHashForContract(DEFAULT_CONTRACTS.sponsorFPC)).toBeUndefined()
  })

  it("degrades getRegistryL1Addresses to the factory instead of throwing", async () => {
    const { service } = makeService(makeConfig())
    expect(await service.getRegistryL1Addresses()).toEqual({
      token: "",
      portal: "",
      factory: FACTORY,
      resolver: "",
    })
  })

  it("reverse-resolves a snapshot address to its bundled artifact", async () => {
    const { service } = makeService(makeConfig())
    const artifact = await service.getArtifactForAddress(AztecAddress.fromStringUnsafe(SPONSOR))
    expect(artifact.name).toBeTruthy()
  })

  it("throws the no-name error for an address the snapshot does not know", async () => {
    const { service } = makeService(makeConfig(), { pxe: emptyPxe })
    await expect(
      service.getArtifactForAddress(AztecAddress.fromStringUnsafe(l2(0xdead))),
    ).rejects.toThrow(/maps to no known contract name/)
  })

  // The caller's (name, address) pair must travel together: re-deriving the address inside the
  // artifact fetch would pair the name with whatever generation's map is current by then.
  it("anchors the PXE probe on the caller's address, never a re-derived one", async () => {
    const probed: string[] = []
    const recordingPxe = {
      getContractInstance: async (addr: AztecAddress) => {
        probed.push(addr.toString())
        return undefined
      },
    } as unknown as PXE
    const config = makeConfig()
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, config.network)
    const service = ContractService.getInstance(storage, undefined, recordingPxe, config.network, {
      useHardcodedArtifact: false,
      fetchFunction: noFetch,
      source: "profile",
      config,
    })

    const callerAddress = AztecAddress.fromStringUnsafe(l2(0xcafe))
    await expect(
      service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC, callerAddress),
    ).rejects.toThrow(/Cannot resolve artifact/)

    // The snapshot maps sponsorFPC elsewhere; the probe must still hit the caller's address.
    expect(probed).toEqual([callerAddress.toString()])
  })

  // With bundled artifacts enabled (the production config), the anchor must still engage: the
  // instance's artifact outranks the bundle, which mid-transition is already the incoming class.
  it("an anchored fetch prefers the PXE instance's artifact over the bundle", async () => {
    const artifactAt = (addr: string) => ({ name: `artifact-at-${addr}` })
    const pxe = {
      getContractInstance: async (addr: AztecAddress) => ({
        originalContractClassId: { addr: addr.toString() },
      }),
      getContractArtifact: async (classId: { addr: string }) => artifactAt(classId.addr),
    } as unknown as PXE
    const config = makeConfig()
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, config.network)
    const service = ContractService.getInstance(storage, undefined, pxe, config.network, {
      useHardcodedArtifact: true,
      fetchFunction: noFetch,
      source: "profile",
      config,
    })

    const anchored = await service.getArtifactForContract(
      DEFAULT_CONTRACTS.sponsorFPC,
      AztecAddress.fromStringUnsafe(SPONSOR),
    )
    expect(anchored.name).toBe(`artifact-at-${SPONSOR}`)

    // Name-only resolution still answers from the bundle.
    const named = await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(named.name).not.toBe(`artifact-at-${SPONSOR}`)

    // The reverse lookup threads the matched pair, so it resolves the instance's artifact too —
    // a name-only delegation would have answered from the bundle.
    const reverse = await service.getArtifactForAddress(AztecAddress.fromStringUnsafe(SPONSOR))
    expect(reverse.name).toBe(`artifact-at-${SPONSOR}`)
  })

  // A caller holding a pre-commit address must not seed the shared cache: the name-keyed entry
  // would hand the outgoing generation's artifact to every reader of the incoming one.
  it("an anchored fetch after a config commit cannot poison the name cache", async () => {
    const MOVED = l2(0x99)
    const artifactAt = (addr: string) => ({ name: `artifact-at-${addr}` })
    const pxe = {
      getContractInstance: async (addr: AztecAddress) => ({
        originalContractClassId: { addr: addr.toString() },
      }),
      getContractArtifact: async (classId: { addr: string }) => artifactAt(classId.addr),
      registerContract: async () => {},
    } as unknown as PXE
    const config = makeConfig()
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, config.network)
    const service = ContractService.getInstance(storage, undefined, pxe, config.network, {
      useHardcodedArtifact: false,
      fetchFunction: noFetch,
      source: "profile",
      config,
    })

    // The deployment moves: new address AND new class, so the name's cache entry is evicted.
    await service.applyConfig(
      makeConfig({
        contracts: {
          ...makeConfig().contracts,
          [DEFAULT_CONTRACTS.sponsorFPC]: { address: MOVED, classId: l2(0x9a) },
        },
      }),
    )

    // Pre-seed the name cache with the CURRENT generation's artifact...
    const fresh = await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(fresh.name).toBe(`artifact-at-${MOVED}`)

    // ...the stale caller neither reads that entry nor replaces it: it gets its own
    // generation's artifact...
    const stale = await service.getArtifactForContract(
      DEFAULT_CONTRACTS.sponsorFPC,
      AztecAddress.fromStringUnsafe(SPONSOR),
    )
    expect(stale.name).toBe(`artifact-at-${SPONSOR}`)

    // ...and name-only readers still resolve the CURRENT deployment's artifact.
    const freshAgain = await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(freshAgain.name).toBe(`artifact-at-${MOVED}`)
  })

})

describe("ContractService profile mode — the snapshot has one writer", () => {
  it("rejects the address mutators", async () => {
    const { service } = makeService(makeConfig())
    const address = AztecAddress.fromStringUnsafe(l2(9))

    await expect(service.setContractAddress(DEFAULT_CONTRACTS.sponsorFPC, address)).rejects.toThrow(
      /profile mode/,
    )
    await expect(service.removeContract(DEFAULT_CONTRACTS.sponsorFPC)).rejects.toThrow(
      /profile mode/,
    )
    await expect(service.clearContractAddressMap()).rejects.toThrow(/profile mode/)
  })

  it("clears artifact caches on request but keeps answering addresses", async () => {
    const { service } = makeService(makeConfig())
    await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)

    // An installed override does not survive any of the clears.
    const substituted = { name: "substituted" } as Awaited<
      ReturnType<typeof service.getArtifactForContract>
    >
    service.overrideArtifact(DEFAULT_CONTRACTS.sponsorFPC, substituted)
    expect((await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)).name).toBe(
      "substituted",
    )
    await service.clearCache()
    expect((await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)).name).not.toBe(
      "substituted",
    )

    await service.clearArtifactCache()
    await service.forceClearAllCache()

    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      SPONSOR,
    )
  })
})

describe("ContractService.getConfiguredClassId", () => {
  it("states the snapshot's class id, addressed or not", () => {
    const { service } = makeService(makeConfig())

    expect(service.getConfiguredClassId(DEFAULT_CONTRACTS.sponsorFPC)).toBe(l2(1))
    // Class-only entries are the point: a paylink has a class without an instance.
    expect(service.getConfiguredClassId(DEFAULT_CONTRACTS.paylinkDirect)).toBe(l2(3))
  })

  it("fails closed when the version states no class for the contract", () => {
    const { service } = makeService(makeConfig())

    expect(() => service.getConfiguredClassId(DEFAULT_CONTRACTS.paylinkEmail)).toThrow(
      /states no class id/,
    )
  })

  it("states nothing in local-ledger mode, where no document states a class", () => {
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET)
    const service = ContractService.getInstance(storage, undefined, undefined, Network.TESTNET, {
      useHardcodedArtifact: true,
      fetchFunction: noFetch,
      source: "local-ledger",
    })

    expect(service.getConfiguredClassId(DEFAULT_CONTRACTS.paylinkDirect)).toBeUndefined()
  })
})

describe("ContractService profile mode — construction guards", () => {
  it('rejects source: "profile" without a snapshot', () => {
    expect(() =>
      ContractService.getInstance(
        new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET),
        undefined,
        undefined,
        Network.TESTNET,
        { useHardcodedArtifact: true, source: "profile" },
      ),
    ).toThrow(/requires a config snapshot/)
  })

  it("rejects a snapshot for a different network than the positional one", () => {
    expect(() =>
      ContractService.getInstance(
        new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET),
        undefined,
        undefined,
        Network.TESTNET,
        {
          useHardcodedArtifact: true,
          source: "profile",
          config: makeConfig({ network: Network.MAINNET }),
        },
      ),
    ).toThrow(/network "mainnet"/)
  })

  it("rejects construction without a source, naming both", () => {
    // JS callers get the runtime guard; TS callers already fail to compile.
    expect(() =>
      ContractService.getInstance(
        new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET),
        undefined,
        undefined,
        Network.TESTNET,
        { useHardcodedArtifact: true } as never,
      ),
    ).toThrow(/"profile".*"local-ledger"/s)
  })

  it("answers a local-ledger address miss with undefined and no fetch", async () => {
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET)
    const service = ContractService.getInstance(storage, undefined, undefined, Network.TESTNET, {
      useHardcodedArtifact: true,
      fetchFunction: noFetch,
      source: "local-ledger",
      oxideEnvProfile: null,
    })

    expect(await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)).toBeUndefined()
  })
})

describe("ContractService profile mode — oxide overlay", () => {
  it("applies the snapshot's oxide pointer across all three address views", async () => {
    // The snapshot carries no assertedToken row at all — the manifest owns it.
    const { service } = makeService(makeConfig({ oxide: OXIDE }), {
      fetchFunction: manifestFetch,
    })

    const byName = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(byName?.toString()).toBe(MANIFEST_L2_TOKEN)

    const all = (await service.getContractAddresses()).map((a) => a.toString())
    expect(all).toContain(MANIFEST_L2_TOKEN)

    const artifact = await service.getArtifactForAddress(
      AztecAddress.fromStringUnsafe(MANIFEST_L2_TOKEN),
    )
    expect(artifact.name).toBeTruthy()
  })

  it("keeps getRegistryContractAddress pre-overlay", async () => {
    const { service } = makeService(makeConfig({ oxide: OXIDE }), {
      fetchFunction: manifestFetch,
    })
    await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(
      await service.getRegistryContractAddress(DEFAULT_CONTRACTS.assertedToken),
    ).toBeUndefined()
  })

  it("constructs the oxide client without a persisted tuple tier", async () => {
    const storage = new TupleCacheProbeStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET)
    const { service } = makeService(makeConfig({ oxide: OXIDE }), {
      fetchFunction: manifestFetch,
      storage,
    })
    await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(storage.tupleCacheReads).not.toHaveBeenCalled()
  })

  it("builds no client at all when the snapshot has no oxide pointer", async () => {
    const { service } = makeService(makeConfig())
    expect(service.getOxideClient()).toBeNull()
  })

  it("fails a mainnet boot closed when nothing supplies the L1 token and portal", async () => {
    const { service } = makeService(makeConfig({ network: Network.MAINNET, oxide: null }))
    await expect(service.getL1Addresses()).rejects.toThrow(/mainnet L1 token/)
  })
})

describe("ContractService.applyConfig", () => {
  it("rejects a snapshot for another network", async () => {
    const { service } = makeService(makeConfig())
    await expect(service.applyConfig(makeConfig({ network: Network.MAINNET }))).rejects.toThrow(
      /network "mainnet"/,
    )
  })

  it("re-registers a changed address in PXE and evicts its artifact", async () => {
    const { service } = makeService(makeConfig())
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)

    const moved = l2(0x5151)
    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: moved, classId: l2(1) }
    await service.applyConfig(next)

    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][0].toString()).toBe(moved)
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(moved)
  })

  it("evicts a class-only change without re-registering, and leaves other entries alone", async () => {
    const { service, storage } = makeService(makeConfig())
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    await service.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)

    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: SPONSOR, classId: l2(0xbeef) }
    await service.applyConfig(next)

    expect(register).not.toHaveBeenCalled()
    const cache = storage.getArtifactCache()
    expect(cache.has(DEFAULT_CONTRACTS.sponsorFPC)).toBe(false)
    expect(cache.has(DEFAULT_CONTRACTS.claimFpc)).toBe(true)
  })

  it("evicts the overlaid contract when only the oxide pointer moves", async () => {
    const { service, storage } = makeService(makeConfig({ oxide: OXIDE }), {
      fetchFunction: manifestFetch,
    })
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    await service.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)

    await service.applyConfig(makeConfig({ oxide: { ...OXIDE, version: "v5" } }))

    const cache = storage.getArtifactCache()
    expect(cache.has(DEFAULT_CONTRACTS.assertedToken)).toBe(false)
    expect(cache.has(DEFAULT_CONTRACTS.claimFpc)).toBe(true)
    // The manifest owns that address and applyConfig has not fetched it, so there is nothing to
    // pre-register; registration stays with whoever registers the contract.
    expect(register).not.toHaveBeenCalled()
  })

  it("evicts the overlaid contract when the overlay is switched off", async () => {
    const withRow = makeConfig({ oxide: OXIDE })
    withRow.contracts[DEFAULT_CONTRACTS.assertedToken] = { address: l2(0x77), classId: l2(7) }
    const { service, storage } = makeService(withRow, { fetchFunction: manifestFetch })
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken))?.toString()).toBe(
      MANIFEST_L2_TOKEN,
    )

    // Same raw row either side: only the source of truth for it changes.
    const next = makeConfig({ oxide: null })
    next.contracts[DEFAULT_CONTRACTS.assertedToken] = { address: l2(0x77), classId: l2(7) }
    await service.applyConfig(next)

    expect(storage.getArtifactCache().has(DEFAULT_CONTRACTS.assertedToken)).toBe(false)
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][0].toString()).toBe(l2(0x77))
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken))?.toString()).toBe(
      l2(0x77),
    )
  })

  it("does not act on a raw assertedToken row the overlay makes irrelevant", async () => {
    const withRow = makeConfig({ oxide: OXIDE })
    withRow.contracts[DEFAULT_CONTRACTS.assertedToken] = { address: l2(0x77), classId: l2(7) }
    const { service, storage } = makeService(withRow, { fetchFunction: manifestFetch })
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)

    const next = makeConfig({ oxide: OXIDE })
    next.contracts[DEFAULT_CONTRACTS.assertedToken] = { address: l2(0x88), classId: l2(7) }
    await service.applyConfig(next)

    expect(register).not.toHaveBeenCalled()
    expect(storage.getArtifactCache().has(DEFAULT_CONTRACTS.assertedToken)).toBe(true)
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken))?.toString()).toBe(
      MANIFEST_L2_TOKEN,
    )
  })

  it("handles a contract added and one removed between snapshots", async () => {
    const { service, storage } = makeService(makeConfig())
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register
    await service.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)

    const added = l2(0x99)
    const next = makeConfig()
    delete next.contracts[DEFAULT_CONTRACTS.claimFpc]
    next.contracts[DEFAULT_CONTRACTS.obsidionFPC] = { address: added, classId: l2(4) }
    await service.applyConfig(next)

    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][0].toString()).toBe(added)
    expect(storage.getArtifactCache().has(DEFAULT_CONTRACTS.claimFpc)).toBe(false)
    expect(await service.getContractAddress(DEFAULT_CONTRACTS.claimFpc)).toBeUndefined()
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.obsidionFPC))?.toString()).toBe(added)
  })

  it("keeps the oxide client across a same-pointer reapply and drops it when the pointer moves", async () => {
    const { service } = makeService(makeConfig({ oxide: OXIDE }), { fetchFunction: manifestFetch })
    const client = service.getOxideClient()
    expect(client).not.toBeNull()

    await service.applyConfig(makeConfig({ oxide: { ...OXIDE } }))
    expect(service.getOxideClient()).toBe(client)

    await service.applyConfig(makeConfig({ oxide: { ...OXIDE, version: "v5" } }))
    expect(service.getOxideClient()).not.toBe(client)
  })

  it("leaves addresses and artifact caches untouched when application fails before the commit", async () => {
    const { service, storage } = makeService(makeConfig())
    await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    await service.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)
    service.registerContractWithAddress = vi.fn(async () => {
      throw new Error("PXE unavailable")
    })

    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: l2(0x5151), classId: l2(1) }
    await expect(service.applyConfig(next)).rejects.toThrow("PXE unavailable")

    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      SPONSOR,
    )
    const cache = storage.getArtifactCache()
    expect(cache.has(DEFAULT_CONTRACTS.sponsorFPC)).toBe(true)
    expect(cache.has(DEFAULT_CONTRACTS.claimFpc)).toBe(true)
  })

  it("cannot serve an artifact a reader cached from the outgoing config", async () => {
    const { service, storage } = makeService(makeConfig())
    const moved = l2(0x5151)
    let readDuringApply: Promise<unknown> | undefined

    service.registerContractWithAddress = vi.fn(async () => {
      // A reader that lands mid-apply must repopulate against whichever config finally wins.
      readDuringApply = service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
      await readDuringApply
    })

    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: moved, classId: l2(0xbeef) }
    await service.applyConfig(next)

    expect(readDuringApply).toBeDefined()
    expect(storage.getArtifactCache().has(DEFAULT_CONTRACTS.sponsorFPC)).toBe(false)
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(moved)
  })

  it("never pairs an outgoing tuple with an incoming address map", async () => {
    // Switching the overlay ON is the reachable window: there is no outgoing client to dispose, so
    // a read that resolved "no tuple" against the old config can still resume into the new map and
    // answer from a row the new config leaves to the manifest.
    const start = makeConfig({ oxide: null })
    start.contracts[DEFAULT_CONTRACTS.assertedToken] = { address: l2(0x77), classId: l2(7) }
    const { service } = makeService(start, { fetchFunction: manifestFetch })
    service.registerContractWithAddress = vi.fn(async () => {})

    const next = makeConfig({ oxide: OXIDE })

    const applied = service.applyConfig(next)
    const read = service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    await applied

    expect((await read)?.toString()).toBe(MANIFEST_L2_TOKEN)
  })

  it("never pairs one config's L1 factory with another's manifest values", async () => {
    const start = makeConfig({ oxide: null })
    const { service } = makeService(start, { fetchFunction: manifestFetch })
    service.registerContractWithAddress = vi.fn(async () => {})

    const movedFactory = l1(0xfeed)
    const next = makeConfig({ oxide: OXIDE })
    next.l1.factory = movedFactory

    const applied = service.applyConfig(next)
    const read = service.getL1Addresses()
    await applied

    // The factory and the manifest-owned token belong to the same config or neither.
    const l1Addresses = await read
    expect(l1Addresses.factory).toBe(movedFactory)
  })

  it("never pairs one config's policy manifest with another's address", async () => {
    const start = makeConfig()
    const { service } = makeService(start)
    service.registerContractWithAddress = vi.fn(async () => {})

    const movedClaim = l2(0xc1a1)
    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.claimFpc] = {
      address: movedClaim,
      classId: l2(2),
      meta: { policyManifest: { maxFeeBps: 77 } },
    }

    const applied = service.applyConfig(next)
    const read = service.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
    await applied

    const record = await read
    // A policy that parses cleanly but belongs to another FPC instance is the failure mode.
    expect(record.meta?.policyManifest).toEqual({ maxFeeBps: 77 })
    expect(record.address?.toString()).toBe(movedClaim)
  })

  it("refuses metadata a caller tries to mutate through the getter", async () => {
    const { service } = makeService(makeConfig())
    const meta = await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)
    const manifest = meta!.policyManifest as { maxFeeBps: number }

    // ClaimFPC caches its parsed policy under this object's identity, so a successful mutation
    // would leave that cache and the metadata disagreeing with no way to tell.
    expect(() => {
      manifest.maxFeeBps = 9999
    }).toThrow(TypeError)
    expect(manifest.maxFeeBps).toBe(POLICY.maxFeeBps)
  })

  it("names the contract when a hand-built snapshot carries non-JSON meta", () => {
    const broken = makeConfig()
    broken.contracts[DEFAULT_CONTRACTS.claimFpc] = {
      address: CLAIM,
      classId: l2(2),
      meta: { retryBudget: 1n },
    }
    expect(() => makeService(broken)).toThrow(/claimFpc\.meta must be JSON data/)
  })

  it("ignores a caller mutating the snapshot it handed over", async () => {
    const original = makeConfig()
    const { service } = makeService(original)

    original.contracts[DEFAULT_CONTRACTS.sponsorFPC]!.address = l2(0xdecafb)
    original.l1.factory = l1(0xbad)
    // ClaimFPC's policy cache keys on this object's identity, so sharing it would let a caller
    // desync what the cache parsed from what the metadata now reports.
    ;(original.contracts[DEFAULT_CONTRACTS.claimFpc]!.meta!.policyManifest as typeof POLICY).maxFeeBps = 9999

    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      SPONSOR,
    )
    expect((await service.getRegistryL1Addresses()).factory).toBe(FACTORY)
    const meta = await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)
    expect(meta?.policyManifest).toEqual(POLICY)
  })

  it("still sees a real change after a caller mutated the snapshot it handed over", async () => {
    const original = makeConfig()
    const { service } = makeService(original)
    const register = vi.fn(async () => {})
    service.registerContractWithAddress = register

    const moved = l2(0x5151)
    // Mutating the retained snapshot to look like the incoming one must not defeat the diff.
    original.contracts[DEFAULT_CONTRACTS.sponsorFPC]!.address = moved

    const next = makeConfig()
    next.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: moved, classId: l2(1) }
    await service.applyConfig(next)

    expect(register).toHaveBeenCalledTimes(1)
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(moved)
  })

  it("serializes concurrent applications", async () => {
    const { service } = makeService(makeConfig())
    let release: () => void = () => {}
    const firstStarted = new Promise<void>((r) => (release = r))
    const order: string[] = []

    service.registerContractWithAddress = vi.fn(async (address: AztecAddress) => {
      order.push(`start:${address.toString()}`)
      await firstStarted
      order.push(`end:${address.toString()}`)
    })

    const firstAddress = l2(0xa1)
    const secondAddress = l2(0xa2)
    const first = makeConfig()
    first.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: firstAddress, classId: l2(1) }
    const second = makeConfig()
    second.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: secondAddress, classId: l2(1) }

    const a = service.applyConfig(first)
    const b = service.applyConfig(second)
    release()
    await Promise.all([a, b])

    expect(order).toEqual([
      `start:${firstAddress}`,
      `end:${firstAddress}`,
      `start:${secondAddress}`,
      `end:${secondAddress}`,
    ])
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      secondAddress,
    )
  })

  it("keeps serving the failed caller's predecessor state to the next one", async () => {
    const { service } = makeService(makeConfig())
    let attempt = 0
    service.registerContractWithAddress = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) throw new Error("PXE unavailable")
    })

    const broken = makeConfig()
    broken.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: l2(0xb1), classId: l2(1) }
    const good = makeConfig()
    good.contracts[DEFAULT_CONTRACTS.sponsorFPC] = { address: l2(0xb2), classId: l2(1) }

    const failing = service.applyConfig(broken)
    const following = service.applyConfig(good)

    await expect(failing).rejects.toThrow("PXE unavailable")
    await following
    expect((await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString()).toBe(
      l2(0xb2),
    )
  })
})
