/**
 * ContractService oxide overlay — unit tests.
 *
 * Proves the read-time overlay invariants from the plan:
 *   - profile active + applied tuple → getL1Addresses returns manifest
 *     token/portal with registry factory/resolver; getContractAddress and
 *     getContractAddresses substitute tuple.l2Token for assertedToken/BOLD
 *   - storage keeps RAW registry values while reads return overlaid ones
 *     (read-time derivation, nothing persisted)
 *   - getRegistry* pre-overlay accessors expose the comparison anchors
 *   - sandbox (no profile) → no client constructed, reads byte-identical
 *   - source and overlay are independent: local-ledger + oxideEnvProfile null → overlay off,
 *     local-ledger + an explicit profile → overlay on
 *   - whole-source fallback: manifest down + no cache → raw registry values
 *   - resetInstance() disposes the client; a fresh instance overlays again
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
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
import type { FetchFunction, OxideEnvProfile } from "@obsidion/core/types"

const __dirname = dirname(fileURLToPath(import.meta.url))

const REGISTRY_PATH = resolve(
  __dirname,
  "../../../backend/address-registry/deployed-contracts.json",
)
const registryJson = JSON.parse(readFileSync(REGISTRY_PATH, "utf-8"))
// The overlay invariants need a non-empty raw assertedToken; the live registry may not have
// deployed one for the current version yet, so inject a deterministic value into the in-memory copy.
if (!registryJson[CONTRACT_SERVICE_VERSION].assertedToken.address.testnet) {
  registryJson[CONTRACT_SERVICE_VERSION].assertedToken.address.testnet =
    "0x0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

const MANIFEST_PATH = resolve(__dirname, "../oxide/fixtures/manifest.json")
const manifestFixture = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8"))

// A manifest whose oxide-owned values all differ from the registry file, so
// every overlay assertion is a real divergence rather than a coincidence.
const ROLLED_L2_TOKEN = "0x2222222222222222222222222222222222222222222222222222222222222222"
const ROLLED_PORTAL = "0x1111111111111111111111111111111111111111"
const ROLLED_TOKEN = "0x3333333333333333333333333333333333333333"
const rolledManifest = JSON.parse(JSON.stringify(manifestFixture))
rolledManifest.versions.v4.current.l2Token = ROLLED_L2_TOKEN
rolledManifest.versions.v4.current.portal = ROLLED_PORTAL
// token lives in the top-level `shared` block (dev.json shape), not `current`
rolledManifest.shared.token = ROLLED_TOKEN
rolledManifest.versions.v4.current.timestamp = "2026-06-09T00:00:00.000Z"

const MANIFEST_URL = "https://manifest.invalid/dev.json"
const REGISTRY_URL = "https://registry.invalid/addresses"

const PROFILE: OxideEnvProfile = { manifestUrl: MANIFEST_URL, version: "v4" }

/** Routes by URL: registry fetches get the on-disk file, manifest fetches get the rolled fixture. */
const routedFetch =
  (manifestBody: unknown | Error): FetchFunction =>
  async (url) => {
    const target = String(url)
    if (target === MANIFEST_URL) {
      if (manifestBody instanceof Error) throw manifestBody
      return new Response(JSON.stringify(manifestBody), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    return new Response(JSON.stringify(registryJson), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  }

function makeService(opts: {
  network?: Network
  manifest?: unknown | Error
  oxideEnvProfile?: OxideEnvProfile | null
  source?: "local-ledger"
  addressRegistryURL?: string
}) {
  const storage = new NodeContractServiceStorage(
    CONTRACT_SERVICE_VERSION,
    opts.network ?? Network.TESTNET,
  )
  const service = ContractService.getInstance(
    storage,
    undefined,
    undefined,
    opts.network ?? Network.TESTNET,
    {
      useHardcodedArtifact: true,
      fetchFunction: routedFetch(opts.manifest ?? rolledManifest),
      ...(opts.source !== undefined ? { source: opts.source } : {}),
      ...(opts.oxideEnvProfile !== undefined ? { oxideEnvProfile: opts.oxideEnvProfile } : {}),
    },
    opts.addressRegistryURL !== undefined ? opts.addressRegistryURL : REGISTRY_URL,
  )
  return { service, storage }
}

const registryAssertedToken: string =
  registryJson[CONTRACT_SERVICE_VERSION].assertedToken.address.testnet

beforeEach(() => {
  ContractService.resetInstance()
})
afterEach(() => {
  ContractService.resetInstance()
})

describe("ContractService oxide overlay", () => {
  it("overlays manifest token/portal in getL1Addresses; factory/resolver stay registry-owned", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    const l1 = await service.getL1Addresses()
    expect(l1.token).toBe(ROLLED_TOKEN)
    expect(l1.portal).toBe(ROLLED_PORTAL)
    expect(l1.factory).toBe(registryJson.l1Addresses.testnet.factory)
  })

  it("getRegistryL1Addresses returns the raw registry values while the overlay is active", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    await service.getL1Addresses() // tuple applied
    const raw = await service.getRegistryL1Addresses()
    expect(raw.token).toBe(registryJson.l1Addresses.testnet.token)
    expect(raw.portal).toBe(registryJson.l1Addresses.testnet.portal)
  })

  it("overlays tuple.l2Token for assertedToken; other contracts untouched", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    const asserted = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(asserted?.toString()).toBe(ROLLED_L2_TOKEN)

    const sponsorFPC = await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    expect(sponsorFPC?.toString()).toBe(
      registryJson[CONTRACT_SERVICE_VERSION].sponsorFPC.address.testnet,
    )
  })

  it("storage keeps RAW registry values while reads return overlaid ones", async () => {
    const { service, storage } = makeService({ oxideEnvProfile: PROFILE })
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    const stored = await storage.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.toString()).toBe(ROLLED_L2_TOKEN)
    expect(stored?.toString()).toBe(registryAssertedToken)
    expect(read?.toString()).not.toBe(stored?.toString())
  })

  it("getRegistryContractAddress returns the stored raw value alongside an active overlay", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    const raw = await service.getRegistryContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(raw?.toString()).toBe(registryAssertedToken)
  })

  it("getContractAddresses substitutes the overlaid value, never a mixed view", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken) // ensure loaded
    const all = (await service.getContractAddresses()).map((a) => a.toString())
    expect(all).toContain(ROLLED_L2_TOKEN)
    expect(all).not.toContain(registryAssertedToken)
  })

  it("sandbox (no profile): oxide client never constructed, reads are raw registry values", async () => {
    // The committed registry file has empty sandbox slots, so register one
    // locally — exactly what the sandbox deploy flow does.
    const { service, storage } = makeService({ network: Network.SANDBOX })
    expect(service.getOxideClient()).toBeNull()

    const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
    const local = AztecAddress.fromStringUnsafe(ROLLED_L2_TOKEN)
    await storage.setContractAddress(DEFAULT_CONTRACTS.assertedToken, local)
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.equals(local)).toBe(true)
  })

  it("deploy mode (local-ledger + oxideEnvProfile null) on testnet: overlay off", async () => {
    const { service, storage } = makeService({ source: "local-ledger", oxideEnvProfile: null })
    expect(service.getOxideClient()).toBeNull()

    const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
    const local = AztecAddress.fromStringUnsafe(ROLLED_L2_TOKEN)
    await storage.setContractAddress(DEFAULT_CONTRACTS.assertedToken, local)
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.equals(local)).toBe(true)
  })

  it("local-ledger with an explicit profile still overlays: source and overlay are independent", async () => {
    const { service, storage } = makeService({ source: "local-ledger", oxideEnvProfile: PROFILE })
    expect(service.getOxideClient()).not.toBeNull()

    const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
    const ledgerToken = AztecAddress.fromStringUnsafe(registryAssertedToken)
    await storage.setContractAddress(DEFAULT_CONTRACTS.assertedToken, ledgerToken)
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.toString()).toBe(ROLLED_L2_TOKEN)
  })

  it("explicit oxideEnvProfile: null disables the overlay on testnet", async () => {
    const { service } = makeService({ oxideEnvProfile: null })
    expect(service.getOxideClient()).toBeNull()
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.toString()).toBe(registryAssertedToken)
  })

  it("manifest down with no cache: whole-source fallback to raw registry values", async () => {
    const { service } = makeService({
      oxideEnvProfile: PROFILE,
      manifest: new Error("manifest unreachable"),
    })
    const l1 = await service.getL1Addresses()
    expect(l1.token).toBe(registryJson.l1Addresses.testnet.token)
    expect(l1.portal).toBe(registryJson.l1Addresses.testnet.portal)
    const read = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.toString()).toBe(registryAssertedToken)
    // Boot-retry was scheduled (no tuple anywhere); dispose via reset so the
    // timer cannot fire into a dead test context.
    ContractService.resetInstance()
  })

  it("resetInstance() disposes the client; a fresh instance overlays again", async () => {
    const { service } = makeService({ oxideEnvProfile: PROFILE })
    await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    const firstClient = service.getOxideClient()
    expect(firstClient?.getCurrentTuple()).not.toBeNull()

    ContractService.resetInstance()

    // Disposed clients never notify: subscribing post-dispose sees nothing
    // even if a refresh is forced.
    let notified = 0
    firstClient?.subscribe(() => notified++)
    await firstClient?.refresh()
    expect(notified).toBe(0)

    const { service: fresh } = makeService({ oxideEnvProfile: PROFILE })
    const read = await fresh.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(read?.toString()).toBe(ROLLED_L2_TOKEN)
    expect(fresh.getOxideClient()).not.toBe(firstClient)
  })
})
