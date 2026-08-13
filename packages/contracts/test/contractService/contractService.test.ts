/**
 * ContractService — unit tests.
 *
 * Scope & rationale
 * -----------------
 * `ContractService` has two meaningful responsibilities:
 *
 *   1. Answer address/metadata/artifact-hash reads from its source — a config snapshot
 *      (`source: "profile"`, covered in configMode.test.ts) or caller-written storage
 *      (`source: "local-ledger"`, covered here).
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
 *   - local-ledger reads answer from storage alone: seeded rows come back, misses are
 *     undefined, nothing ever fetches (every service takes an exploding fetchFunction).
 *   - artifact hashes read the caller-seeded cache only.
 *   - metadata and L1 addresses: a local ledger states none (undefined / throw).
 *   - hardcoded-artifact resolution is network-free.
 *   - the mainnet L1 fail-closed guard, and that a valid oxide tuple satisfies it.
 *
 * Runs in ~tens of milliseconds. Belongs in every CI run, not just ci-sandbox.
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  Network,
} from "../../src"
import type { ContractServiceConfig, FetchFunction } from "@obsidion/core/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

// Fetcher that throws if anyone invokes it — proves local-ledger reads and
// hardcoded-artifact resolution are offline.
const explodingFetch: FetchFunction = async (url) => {
  throw new Error(`Unexpected network call (${url}): test expected zero HTTP traffic`)
}

const SPONSOR_ADDR = "0x00" + "51".repeat(31)
const SPONSOR_HASH = "0x00" + "aa".repeat(31)

function buildService(opts: {
  version?: string
  network?: Network
  useHardcodedArtifact?: boolean
  pxe?: unknown
}) {
  const storage = new NodeContractServiceStorage(
    opts.version ?? CONTRACT_SERVICE_VERSION,
    opts.network ?? Network.TESTNET,
  )
  const service = ContractService.getInstance(
    storage,
    undefined,
    opts.pxe as never,
    opts.network ?? Network.TESTNET,
    {
      useHardcodedArtifact: opts.useHardcodedArtifact ?? true,
      fetchFunction: explodingFetch,
      source: "local-ledger",
      oxideEnvProfile: null,
    },
  )
  return { service, storage }
}

describe("ContractService", () => {
  beforeEach(() => {
    ContractService.resetInstance()
  })

  afterAll(() => {
    ContractService.resetInstance()
  })

  describe("local-ledger reads", () => {
    it("answers a seeded address from storage without touching the network", async () => {
      const { service, storage } = buildService({})
      await storage.setContractAddress(
        DEFAULT_CONTRACTS.sponsorFPC,
        AztecAddress.fromStringUnsafe(SPONSOR_ADDR),
      )

      const actual = await service.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
      expect(actual?.toString()).toBe(SPONSOR_ADDR)
    })

    it("answers a miss with undefined — there is nothing to refetch", async () => {
      const { service } = buildService({})
      expect(await service.getContractAddress(DEFAULT_CONTRACTS.assertedToken)).toBeUndefined()
    })

    it("reads artifact hashes from the caller-seeded cache only", async () => {
      const { service, storage } = buildService({})
      await storage.setArtifactHashCache(DEFAULT_CONTRACTS.sponsorFPC, SPONSOR_HASH)

      expect(await service.getArtifactHashForContract(DEFAULT_CONTRACTS.sponsorFPC)).toBe(
        SPONSOR_HASH,
      )
      expect(
        await service.getArtifactHashForContract(DEFAULT_CONTRACTS.obsidionFPC),
      ).toBeUndefined()
    })

    it("states no contract metadata — only a profile document carries it", async () => {
      const { service } = buildService({})
      expect(await service.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)).toBeUndefined()
    })

    it("throws on an L1 address read — a local ledger states none", async () => {
      const { service } = buildService({})
      await expect(service.getL1Addresses()).rejects.toThrow(/No L1 addresses found/)
    })

    it("pairs the stored address with undefined metadata in getContractRecord", async () => {
      const { service, storage } = buildService({})
      await storage.setContractAddress(
        DEFAULT_CONTRACTS.claimFpc,
        AztecAddress.fromStringUnsafe(SPONSOR_ADDR),
      )

      const record = await service.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
      expect(record.address?.toString()).toBe(SPONSOR_ADDR)
      expect(record.meta).toBeUndefined()
    })
  })

  it("resolves a hardcoded artifact without any network call", async () => {
    const { service } = buildService({})

    const artifact = await service.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
    expect(artifact).toBeDefined()
    expect(artifact.name).toBe("SponsorFPC")
    expect(artifact.functions.length).toBeGreaterThan(0)
  })

  // Mainnet reads token/portal from the oxide manifest tuple. Without a tuple, the raw
  // pre-overlay values (empty in a profile snapshot) must fail closed rather than boot
  // flows against "". configMode.test.ts pins the no-tuple throw; this pins the guard
  // NOT false-tripping when a valid tuple overlays.
  it("overlays token/portal from a valid oxide tuple on mainnet (guard does not false-trip)", async () => {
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
    const manifestFetch: FetchFunction = async (url) => {
      if (String(url) !== oxideUrl) throw new Error(`unexpected fetch: ${url}`)
      return new Response(JSON.stringify(prodManifest), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    const config: ContractServiceConfig = {
      network: Network.MAINNET,
      contracts: {},
      l1: { factory: "0x" + "fa".repeat(20) },
      oxide: { manifestUrl: oxideUrl, version: "v4", expectedGitSha: PROD_SHA },
    }
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.MAINNET)
    const service = ContractService.getInstance(storage, undefined, undefined, Network.MAINNET, {
      useHardcodedArtifact: true,
      fetchFunction: manifestFetch,
      source: "profile",
      config,
    })
    const l1 = await service.getL1Addresses()
    expect(l1.token).toBe(prodManifest.shared.token)
    expect(l1.portal).toBe(prodManifest.versions.v4.current.portal)
    expect(l1.factory).toBe(config.l1.factory)
    service.getOxideClient()?.dispose()
  })

  describe("local resolution is exhaustive — there is no remote fallback", () => {
    it("names useHardcodedArtifact when the contract name resolved but nothing local had it", async () => {
      // No address is seeded, so the PXE step is skipped — this lands on the
      // named-contract branch.
      const { service } = buildService({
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
      const { service } = buildService({ pxe })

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
      const { service } = buildService({ pxe })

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
      const { service } = buildService({ pxe })

      await expect(service.getArtifactForAddress(await AztecAddress.random())).rejects.toThrow(
        /artifact buffer corrupt/,
      )
    })
  })
})
