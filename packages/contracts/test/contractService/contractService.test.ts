/**
 * ContractService — unit tests.
 *
 * Scope & rationale
 * -----------------
 * `ContractService` has two meaningful responsibilities:
 *
 *   1. Fetch a JSON registry over HTTP and parse it into an in-memory address map
 *      (`fetchAddressesForRegistry` → `getContractAddress`, `getArtifactHashForContract`,
 *      `getL1Addresses`).
 *   2. Resolve contract artifacts from bundled JSON when `useHardcodedArtifact: true`,
 *      or from the PXE cache. Resolution is local only; exhausting both throws
 *      (`getArtifactForContract`, `getArtifactForAddress`).
 *
 * Only `registerContractWithName` / `registerContractWithAddress` touch PXE + node.
 * Those paths are already exercised end-to-end by every downstream integration test
 * that uses ContractService — the oidc-jwk-cron, fpc_deployer, fee_juice_bridging,
 * alpha_account, paylink/*. If `registerContractWithName` ever regresses the
 * breakage is loud and immediate in those suites. We don't duplicate that here.
 *
 * What we DO test (this file):
 *   - registry JSON → address map (structural; no hardcoded addresses).
 *   - `getL1Addresses` reads the `l1Addresses` section correctly.
 *   - hardcoded-artifact resolution is network-free (`fetchFunction` that throws
 *     proves we never hit the wire).
 *   - graceful handling of an unknown version key (current behavior: log + return,
 *     don't throw — `ContractService.ts:275–278`).
 *   - fetch error surfaces as a thrown Error (`Failed to fetch registry`).
 *
 * Why no sandbox / testnet?
 *   - `ContractService` itself only speaks HTTP + filesystem bundled JSON. We stub
 *     the HTTP with a `fetchFunction` that reads `deployed-contracts.json` from
 *     disk — the exact same file the production HTTP registry serves, so the
 *     test is still sensitive to registry schema drift.
 *   - Tests assert structure (the address the service returns matches the address
 *     in the file), not specific values. Redeploys update the file, and the test
 *     re-reads it on each run. No chain state, no post-deploy maintenance.
 *   - Runs in ~tens of milliseconds. Belongs in every CI run, not just
 *     ci-sandbox.
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, resolve } from "path"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  Network,
} from "../../src"
import type { ContractName, FetchFunction } from "../../src/services/types.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const __dirname = dirname(fileURLToPath(import.meta.url))

// Read the actual on-disk registry — same file the production HTTP server serves.
const REGISTRY_PATH = resolve(
  __dirname,
  "../../../backend/address-registry/deployed-contracts.json",
)
const registryJson = JSON.parse(readFileSync(REGISTRY_PATH, "utf-8"))

// Fetcher that mimics the address-registry HTTP server: ignores the URL,
// returns the file's current contents as JSON.
const fileFetch: FetchFunction = async (_url, _init) =>
  new Response(JSON.stringify(registryJson), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })

// Fetcher that throws if anyone invokes it — proves the hardcoded-artifact
// path is offline.
const explodingFetch: FetchFunction = async () => {
  throw new Error("Unexpected network call: test expected zero HTTP traffic")
}

// A URL value is required by getInstance() but the fileFetch ignores it.
const DUMMY_URL = "https://registry.invalid/addresses"

// Contracts that the current v0.0.1 deploy plan actually writes addresses for
// (intersection of `DEFAULT_CONTRACTS_NAME` and what `deploy.ts` Step D–G
// produces). DAI/WETH/etc. are in DEFAULT_CONTRACTS but not deployed, so their
// network address is absent/empty in the registry — the parser correctly skips
// them. Structure-asserted against the file; survives redeploys.
const EXPECTED_DEPLOYED: ContractName[] = [
  DEFAULT_CONTRACTS.sponsorFPC,
  DEFAULT_CONTRACTS.obsidionFPC,
  DEFAULT_CONTRACTS.oidcKeyRegistry,
  DEFAULT_CONTRACTS.assertedToken,
]

// Tests assert against testnet because that's where the current v0.0.1 deploy
// lives (sandbox is wiped at the start of every CI run, so sandbox addresses
// aren't checked into the file).
const TEST_NETWORK = Network.TESTNET

function buildService(opts: {
  fetchFunction: FetchFunction
  version?: string
  network?: Network
  useHardcodedArtifact?: boolean
  pxe?: unknown
}) {
  const storage = new NodeContractServiceStorage(
    opts.version ?? CONTRACT_SERVICE_VERSION,
    opts.network ?? TEST_NETWORK,
  )
  return ContractService.getInstance(
    storage,
    undefined,
    opts.pxe as never,
    opts.network ?? TEST_NETWORK,
    {
      useHardcodedArtifact: opts.useHardcodedArtifact ?? true,
      fetchFunction: opts.fetchFunction,
    },
    DUMMY_URL,
  )
}

describe("ContractService", () => {
  beforeEach(() => {
    ContractService.resetInstance()
  })

  afterAll(() => {
    ContractService.resetInstance()
  })

  it("parses the registry JSON into an address map for the active network", async () => {
    const service = buildService({ fetchFunction: fileFetch })
    await service.fetchAddressesForRegistry()

    // Only assert against contracts whose current-version address on the chosen
    // network is actually present in the registry. A mid-migration file (e.g.
    // fresh deploy that partially completed, or only deployed to one network)
    // would otherwise make this flap. EXPECTED_DEPLOYED is a soft allowlist —
    // we don't require all of them, we require consistency for the ones that
    // are there.
    const presentInRegistry = EXPECTED_DEPLOYED.filter((name) => {
      const addr = registryJson[CONTRACT_SERVICE_VERSION]?.[name]?.address?.[TEST_NETWORK]
      return typeof addr === "string" && addr.length > 0
    })
    expect(
      presentInRegistry.length,
      `no deployed contracts for ${TEST_NETWORK}@v${CONTRACT_SERVICE_VERSION} — run the deploy script first`,
    ).toBeGreaterThan(0)

    for (const name of presentInRegistry) {
      const expected = registryJson[CONTRACT_SERVICE_VERSION][name].address[TEST_NETWORK]
      const actual = await service.getContractAddress(name)
      expect(actual, `${name} should be parsed into the map`).toBeDefined()
      expect(actual!.toString()).toBe(expected)
    }
  })

  it("caches artifact hashes alongside addresses", async () => {
    const service = buildService({ fetchFunction: fileFetch })
    await service.fetchAddressesForRegistry()

    const expectedHash =
      registryJson[CONTRACT_SERVICE_VERSION]?.[DEFAULT_CONTRACTS.sponsorFPC]?.artifactHash
    expect(expectedHash).toBeTruthy()

    const cachedHash = await service.getArtifactHashForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(cachedHash).toBe(expectedHash)
  })

  it("selects contract-specific public metadata for the active network", async () => {
    const testnetPolicy = { version: 1, depth: 6, root: "0x01", entries: [] }
    const sandboxPolicy = { version: 1, depth: 6, root: "0x02", entries: [] }
    const registry = {
      ...registryJson,
      [CONTRACT_SERVICE_VERSION]: {
        ...registryJson[CONTRACT_SERVICE_VERSION],
        [DEFAULT_CONTRACTS.claimFpc]: {
          ...(registryJson[CONTRACT_SERVICE_VERSION]?.[DEFAULT_CONTRACTS.claimFpc] ?? {}),
          policyManifest: {
            [Network.TESTNET]: testnetPolicy,
            [Network.SANDBOX]: sandboxPolicy,
          },
        },
      },
    }
    const fetchFunction: FetchFunction = async () =>
      new Response(JSON.stringify(registry), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    const testnetService = buildService({ fetchFunction, network: Network.TESTNET })

    const testnetMetadata = await testnetService.getRegistryContractMetadata(
      DEFAULT_CONTRACTS.claimFpc,
    )

    expect(testnetMetadata?.policyManifest).toEqual(testnetPolicy)

    ContractService.resetInstance()
    const sandboxService = buildService({ fetchFunction, network: Network.SANDBOX })
    const sandboxMetadata = await sandboxService.getRegistryContractMetadata(
      DEFAULT_CONTRACTS.claimFpc,
    )

    expect(sandboxMetadata?.policyManifest).toEqual(sandboxPolicy)
  })

  it("accepts a legacy flat policy manifest during registry migration", async () => {
    const policyManifest = { version: 1, depth: 6, root: "0x01", entries: [] }
    const registry = {
      ...registryJson,
      [CONTRACT_SERVICE_VERSION]: {
        ...registryJson[CONTRACT_SERVICE_VERSION],
        [DEFAULT_CONTRACTS.claimFpc]: {
          ...(registryJson[CONTRACT_SERVICE_VERSION]?.[DEFAULT_CONTRACTS.claimFpc] ?? {}),
          policyManifest,
        },
      },
    }
    const fetchFunction: FetchFunction = async () =>
      new Response(JSON.stringify(registry), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    const service = buildService({ fetchFunction })

    const metadata = await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)

    expect(metadata?.policyManifest).toEqual(policyManifest)
  })

  it("returns L1 addresses from the l1Addresses section", async () => {
    const service = buildService({ fetchFunction: fileFetch })
    const l1 = await service.getL1Addresses()
    const expected = registryJson.l1Addresses?.[TEST_NETWORK]
    expect(expected).toBeDefined()

    expect(l1.token).toBe(expected.token)
    expect(l1.portal).toBe(expected.portal)
    expect(l1.factory).toBe(expected.factory)
    // resolver is absent from the schema — stays undefined, no regression.
    expect(l1.resolver).toBeUndefined()
  })

  // Mainnet reads token/portal from the oxide manifest tuple. Without a tuple,
  // empty or zero registry values must fail closed rather than boot flows
  // against "" — asserted on synthetic registries so the tests hold regardless
  // of what the committed registry file carries.
  describe("mainnet L1 fail-closed", () => {
    it("throws when token/portal are empty and no oxide tuple resolves", async () => {
      const emptyRegistry = {
        ...registryJson,
        l1Addresses: {
          ...registryJson.l1Addresses,
          mainnet: { token: "", portal: "", factory: "" },
        },
      }
      const emptyFetch: FetchFunction = async () =>
        new Response(JSON.stringify(emptyRegistry), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      const service = buildService({ fetchFunction: emptyFetch, network: Network.MAINNET })
      await expect(service.getL1Addresses()).rejects.toThrow(/mainnet L1 token/)
    })

    it("throws when token/portal are all-zero placeholders and no oxide tuple resolves", async () => {
      const zeroRegistry = {
        ...registryJson,
        l1Addresses: {
          ...registryJson.l1Addresses,
          mainnet: { token: `0x${"0".repeat(40)}`, portal: `0x${"0".repeat(40)}`, factory: "" },
        },
      }
      const zeroFetch: FetchFunction = async () =>
        new Response(JSON.stringify(zeroRegistry), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      const service = buildService({ fetchFunction: zeroFetch, network: Network.MAINNET })
      await expect(service.getL1Addresses()).rejects.toThrow(/mainnet L1 token is the zero address/)
    })

    it("returns the registry L1 addresses when they are valid and no oxide tuple resolves", async () => {
      const token = "0x1111111111111111111111111111111111111111"
      const portal = "0x2222222222222222222222222222222222222222"
      const validRegistry = {
        ...registryJson,
        l1Addresses: { ...registryJson.l1Addresses, mainnet: { token, portal, factory: "" } },
      }
      const validFetch: FetchFunction = async () =>
        new Response(JSON.stringify(validRegistry), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      const service = buildService({ fetchFunction: validFetch, network: Network.MAINNET })
      const l1 = await service.getL1Addresses()
      expect(l1.token).toBe(token)
      expect(l1.portal).toBe(portal)
    })

    it("overlays token/portal from a valid oxide tuple and boots (guard does not false-trip)", async () => {
      const PROD_SHA = "3e22bc848458039c94b406de93075581e00177e5"
      const prodManifest = {
        schemaVersion: "2",
        shared: {
          token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
          registry: "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2",
          accountFactory: "0xb22f566d8dc7b00d26fe4269e671a4afddce4999",
          entryPoint: "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
          ensDomain: "oxide.eth",
          depositFeeStore: "0x3333333333333333333333333333333333333333",
          resolverGatewayUrl: "https://resolver.oxide.example/gateway",
        },
        versions: {
          v4: {
            current: {
              version: "v4",
              gitSha: PROD_SHA,
              timestamp: "2026-06-30T14:36:14.825Z",
              portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
              l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
              enclaveUrl: "http://54.144.26.3:8080/rpc",
              rollupVersion: "4127419662",
              pool: "0x1111111111111111111111111111111111111111",
              l2SipaBroadcaster: `0x${"22".repeat(32)}`,
            },
          },
        },
      }
      const oxideUrl = "https://oxide.invalid/prod.json"
      const fetchBoth: FetchFunction = async (url) =>
        new Response(
          JSON.stringify(String(url).includes("oxide.invalid") ? prodManifest : registryJson),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        )
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.MAINNET)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        Network.MAINNET,
        {
          useHardcodedArtifact: true,
          fetchFunction: fetchBoth,
          oxideEnvProfile: { manifestUrl: oxideUrl, version: "v4", expectedGitSha: PROD_SHA },
        },
        DUMMY_URL,
      )
      const l1 = await service.getL1Addresses()
      expect(l1.token).toBe(prodManifest.shared.token)
      expect(l1.portal).toBe(prodManifest.versions.v4.current.portal)
      service.getOxideClient()?.dispose()
    })
  })

  it("resolves a hardcoded artifact without any network call", async () => {
    const service = buildService({ fetchFunction: explodingFetch })

    const artifact = await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(artifact).toBeDefined()
    expect(artifact.name).toBe("SponsorFPC")
    expect(artifact.functions.length).toBeGreaterThan(0)
  })

  describe("local resolution is exhaustive — there is no remote fallback", () => {
    it("names useHardcodedArtifact when the contract name resolved but nothing local had it", async () => {
      // Sandbox slots are empty in the checked-in registry, so no address resolves
      // and the PXE step is skipped — this lands on the named-contract branch.
      const service = buildService({
        fetchFunction: fileFetch,
        network: Network.SANDBOX,
        useHardcodedArtifact: false,
      })

      await expect(service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)).rejects.toThrow(
        /useHardcodedArtifact/,
      )
    })

    it("does NOT name useHardcodedArtifact when no contract name could be resolved", async () => {
      // That lever cannot work without a name — the hardcoded branch requires one.
      const pxe = { getContractInstance: async () => undefined }
      const service = buildService({ fetchFunction: fileFetch, pxe })
      await service.fetchAddressesForRegistry()

      const unknown = await AztecAddress.random()
      await expect(service.getArtifactForAddress(unknown)).rejects.toThrow(
        /maps to no known contract name/,
      )
      await expect(service.getArtifactForAddress(unknown)).rejects.not.toThrow(
        /useHardcodedArtifact/,
      )
    })

    it("propagates a failing instance lookup instead of reporting it as a cache miss", async () => {
      const pxe = {
        getContractInstance: async () => {
          throw new Error("PXE RPC unavailable")
        },
      }
      const service = buildService({ fetchFunction: fileFetch, pxe })
      await service.fetchAddressesForRegistry()

      await expect(service.getArtifactForAddress(await AztecAddress.random())).rejects.toThrow(
        /PXE RPC unavailable/,
      )
    })

    it("propagates a failing artifact lookup for a known instance", async () => {
      // Both PXE lookups answer undefined when an entry is merely absent, so a
      // throw here means a dead store or an undecodable buffer — never a miss.
      const pxe = {
        getContractInstance: async () => ({ originalContractClassId: "0xabc" }),
        getContractArtifact: async () => {
          throw new Error("artifact buffer corrupt")
        },
      }
      const service = buildService({ fetchFunction: fileFetch, pxe })
      await service.fetchAddressesForRegistry()

      await expect(service.getArtifactForAddress(await AztecAddress.random())).rejects.toThrow(
        /artifact buffer corrupt/,
      )
    })
  })

  it("returns undefined for a DEFAULT_CONTRACTS entry with no deployment on the active network", async () => {
    // Build with sandbox — sandbox slots are intentionally left empty in
    // the checked-in registry (sandbox is wiped at the start of every CI
    // run). All DEFAULT_CONTRACTS entries have empty `sandbox` addresses,
    // so any of them exercises the "registered name, missing address"
    // branch. Sandbox is the right network here because testnet's assertedToken
    // slot is populated by the oxide deployment.
    const service = buildService({ fetchFunction: fileFetch, network: Network.SANDBOX })
    await service.fetchAddressesForRegistry()

    const assertedToken = await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
    expect(assertedToken).toBeUndefined()
  })

  it("does not throw if the requested version is missing from the registry", async () => {
    const service = buildService({
      fetchFunction: fileFetch,
      version: "99.99.99-nonexistent",
    })

    // ContractService.ts:275-278 logs and returns — does not throw.
    await expect(service.fetchAddressesForRegistry()).resolves.toBeUndefined()

    const addr = await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    expect(addr).toBeUndefined()
  })

  it("surfaces fetch errors as a thrown Error", async () => {
    const errorFetch: FetchFunction = async () =>
      new Response("<html>502</html>", { status: 502, statusText: "Bad Gateway" })
    const service = buildService({ fetchFunction: errorFetch })

    await expect(service.fetchAddressesForRegistry()).rejects.toThrow(/Failed to fetch registry/)
  })

  describe("getContractRecord", () => {
    it("pairs the redeployed address with the manifest published beside it", async () => {
      // A stored address that predates the registry's current record is the case worth pinning:
      // reading the address before the metadata answers from storage and pairs the OLD address
      // with the NEW manifest, which is a policy pointed at an FPC that no longer holds it.
      const stale = AztecAddress.fromStringUnsafe("0x" + "11".repeat(32))
      const redeployed = "0x" + "22".repeat(32)
      const manifest = { version: 1, root: "0x" + "33".repeat(32) }

      const published = JSON.parse(JSON.stringify(registryJson))
      published[CONTRACT_SERVICE_VERSION].claimFpc = {
        address: { [TEST_NETWORK]: redeployed },
        policyManifest: manifest,
      }

      // Seed EVERY contract the load-if-needed completeness check looks at, not just the stale
      // one. Otherwise an address-first implementation could be rescued by that check deciding to
      // fetch anyway, and this test would quietly stop being about ordering.
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, TEST_NETWORK)
      for (const [index, name] of DEFAULT_CONTRACTS_NAME.entries()) {
        const filler = "0x" + (index + 0xa0).toString(16).padStart(64, "0")
        await storage.setContractAddress(name, AztecAddress.fromStringUnsafe(filler))
      }
      await storage.setContractAddress(DEFAULT_CONTRACTS.claimFpc, stale)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        TEST_NETWORK,
        {
          useHardcodedArtifact: true,
          fetchFunction: async () =>
            new Response(JSON.stringify(published), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
        },
        DUMMY_URL,
      )

      const record = await service.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
      expect(record.address?.toString()).toBe(redeployed)
      expect(record.meta?.policyManifest).toEqual(manifest)
    })
  })

  // S3+CloudFront layout: ADDRESS_REGISTRY_URL points at /latest.json, which is a
  // pointer `{ version }` resolved to `<base>/<version>.json` for the actual payload.
  describe("versioned registry (S3 layout)", () => {
    const POINTER_URL = "https://registry.invalid/addresses/latest.json"

    function recordingFetch(opts: {
      pointerVersion?: string
      pointerStatus?: number
      pointerBody?: unknown
    }): { fetch: FetchFunction; calls: string[] } {
      const calls: string[] = []
      const fetch: FetchFunction = async (url) => {
        calls.push(String(url))
        if (String(url).endsWith("/latest.json")) {
          const status = opts.pointerStatus ?? 200
          const body =
            opts.pointerBody !== undefined
              ? opts.pointerBody
              : { version: opts.pointerVersion ?? CONTRACT_SERVICE_VERSION }
          return new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
          })
        }
        return new Response(JSON.stringify(registryJson), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      return { fetch, calls }
    }

    it("resolves /latest.json then fetches /<version>.json", async () => {
      const { fetch, calls } = recordingFetch({ pointerVersion: CONTRACT_SERVICE_VERSION })
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, TEST_NETWORK)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        TEST_NETWORK,
        { useHardcodedArtifact: true, fetchFunction: fetch },
        POINTER_URL,
      )

      await service.fetchAddressesForRegistry()

      expect(calls).toEqual([
        POINTER_URL,
        `https://registry.invalid/addresses/${CONTRACT_SERVICE_VERSION}.json`,
      ])

      const sponsorFPC =
        registryJson[CONTRACT_SERVICE_VERSION]?.[DEFAULT_CONTRACTS.sponsorFPC]?.address?.[
          TEST_NETWORK
        ]
      if (typeof sponsorFPC === "string" && sponsorFPC.length > 0) {
        const actual = await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
        expect(actual?.toString()).toBe(sponsorFPC)
      }
    })

    it("throws on a malformed pointer", async () => {
      const { fetch } = recordingFetch({ pointerBody: { not_version: "oops" } })
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, TEST_NETWORK)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        TEST_NETWORK,
        { useHardcodedArtifact: true, fetchFunction: fetch },
        POINTER_URL,
      )

      await expect(service.fetchAddressesForRegistry()).rejects.toThrow(
        /Malformed registry pointer/,
      )
    })

    it("surfaces a non-OK pointer response", async () => {
      const { fetch } = recordingFetch({ pointerStatus: 503 })
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, TEST_NETWORK)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        TEST_NETWORK,
        { useHardcodedArtifact: true, fetchFunction: fetch },
        POINTER_URL,
      )

      await expect(service.fetchAddressesForRegistry()).rejects.toThrow(
        /Failed to fetch registry pointer/,
      )
    })

    it("does not pre-resolve when the URL is not a pointer", async () => {
      // A direct pin to /<version>.json (or the legacy Express endpoint) should be
      // fetched as-is — only one HTTP call, the pointer logic is skipped entirely.
      const calls: string[] = []
      const directFetch: FetchFunction = async (url) => {
        calls.push(String(url))
        return new Response(JSON.stringify(registryJson), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      const directUrl = `https://registry.invalid/addresses/${CONTRACT_SERVICE_VERSION}.json`
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, TEST_NETWORK)
      const service = ContractService.getInstance(
        storage,
        undefined,
        undefined,
        TEST_NETWORK,
        {
          useHardcodedArtifact: true,
          fetchFunction: directFetch,
        },
        directUrl,
      )

      await service.fetchAddressesForRegistry()
      expect(calls).toEqual([directUrl])
    })
  })
})
