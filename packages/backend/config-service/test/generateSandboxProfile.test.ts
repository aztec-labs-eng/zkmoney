import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it, vi } from "vitest"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import {
  type ConfigProfile,
  type ConfigVersion,
  isL2ContractEntry,
  isSupportedVersion,
  parseConfigProfile,
} from "@obsidion/config-service"
import {
  type ClassIdResolver,
  type SandboxEndpoints,
  SANDBOX_VERSION_ID,
  buildSandboxProfile,
  sandboxEndpoints,
} from "../src/generateSandboxProfile.ts"

/** The generator emits only entries this build's schema speaks; narrow once for the assertions. */
function liveVersion(profile: ConfigProfile): ConfigVersion {
  const entry = profile.versions[SANDBOX_VERSION_ID]
  if (!entry || !isSupportedVersion(entry)) throw new Error("expected a supported sandbox version")
  return entry
}

/**
 * Inputs are injected — registry, manifest and class ids — so the suite never needs a deployed
 * sandbox or a built artifact tree.
 */

const L2 = (nibble: string) => `0x${nibble.repeat(64)}`
const SPONSOR_FPC = L2("1")
const OBSIDION_FPC = L2("2")
const OIDC_KEY_REGISTRY = L2("3")
const CLAIM_FPC = L2("4")
const PASSWORD_FPC = L2("5")
const L2_TOKEN = L2("6")
const ACCOUNT_FACTORY = "0x1111111111111111111111111111111111111111"

const POLICY_MANIFEST = {
  version: 1,
  depth: 6,
  root: L2("7"),
  entries: [{ kind: 2, target: L2("8"), selector: L2("9").slice(0, 66), maxFee: "10000000000000" }],
}

function registryDoc(): any {
  return {
    [CONTRACT_SERVICE_VERSION]: {
      adminAccount: { address: { testnet: "", mainnet: "", sandbox: L2("a") }, artifactHash: "" },
      sponsorFPC: {
        address: { testnet: "", mainnet: "", sandbox: SPONSOR_FPC },
        artifactHash: L2("b"),
      },
      obsidionFPC: {
        address: { testnet: "", mainnet: "", sandbox: OBSIDION_FPC },
        artifactHash: L2("b"),
      },
      oidcKeyRegistry: {
        address: { testnet: "", mainnet: "", sandbox: OIDC_KEY_REGISTRY },
        artifactHash: L2("b"),
      },
      // deploySandboxOxide patches the live l2Token in here before the generator ever runs.
      assertedToken: { address: { testnet: "", mainnet: "", sandbox: L2_TOKEN }, artifactHash: "" },
      passwordFPC: {
        address: { testnet: "", mainnet: "", sandbox: PASSWORD_FPC },
        artifactHash: L2("b"),
      },
      claimFpc: {
        address: { testnet: "", mainnet: "", sandbox: CLAIM_FPC },
        artifactHash: L2("b"),
        configHash: { sandbox: L2("c") },
        policyManifest: { sandbox: POLICY_MANIFEST },
      },
      l1Addresses: { sandbox: { token: ACCOUNT_FACTORY, portal: ACCOUNT_FACTORY } },
    },
  }
}

function manifestDoc(): any {
  return {
    schemaVersion: "3",
    shared: {
      chainId: "31337",
      token: "0x2222222222222222222222222222222222222222",
      accountRegistry: "0x3333333333333333333333333333333333333333",
      accountFactory: ACCOUNT_FACTORY,
    },
    versions: {
      // Oxide's stack key, not the wallet version the profile builds.
      v4: {
        current: {
          version: "v4",
          gitSha: "local",
          timestamp: "2026-08-12T00:00:00.000Z",
          portal: "0x4444444444444444444444444444444444444444",
          pool: "0x5555555555555555555555555555555555555555",
          l2Token: L2_TOKEN,
          enclaveUrl: "http://localhost:5071/rpc",
          rollupVersion: "1821665230",
        },
        history: [],
      },
    },
  }
}

/** Deterministic stand-in for the artifact→class computation, keyed by artifact path. */
function classIds(missing: string[] = []): ClassIdResolver {
  return async (artifactPath) => {
    if (missing.some((fragment) => artifactPath.includes(fragment))) return undefined
    const seed = [...artifactPath].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 0xffff, 7)
    return `0x${seed.toString(16).padStart(4, "0").repeat(16)}`
  }
}

const ENDPOINTS: SandboxEndpoints = {
  nodeUrl: "http://localhost:8080",
  l1RpcUrl: "http://localhost:8545",
  accountServiceUrl: "http://localhost:5060",
  zkmoneyApiUrl: "http://localhost:5090",
  paylinkDomain: "https://paylink.zk.money",
  oxideManifestUrl: "http://localhost:8083/oxide/sandbox.json",
}

function build(overrides: Partial<Parameters<typeof buildSandboxProfile>[0]> = {}) {
  return buildSandboxProfile({
    registry: registryDoc(),
    manifest: manifestDoc(),
    classIdFor: classIds(),
    endpoints: ENDPOINTS,
    now: () => new Date("2026-08-12T09:00:00.000Z"),
    warn: () => {},
    ...overrides,
  })
}

describe("sandbox profile document", () => {
  it("validates strictly", async () => {
    const profile = await build()
    // Round-tripped through JSON: what the file layer will actually re-validate per request.
    expect(() => parseConfigProfile(JSON.parse(JSON.stringify(profile)))).not.toThrow()
    expect(profile.profileId).toBe("sandbox")
    expect(profile.network).toBe("sandbox")
    expect(Object.keys(profile.versions)).toEqual([SANDBOX_VERSION_ID])
  })

  it("expires 24h after publication", async () => {
    const profile = await build()
    expect(profile.publishedAt).toBe("2026-08-12T09:00:00.000Z")
    expect(profile.expiresAt).toBe("2026-08-13T09:00:00.000Z")
  })

  it("names its sole version as current", async () => {
    const profile = await build()
    expect(profile.current).toBe(SANDBOX_VERSION_ID)
    expect(profile.versions[profile.current]).toBeDefined()
  })

  it("records the publish-stamp of the manifest entry it was generated from", async () => {
    const profile = await build()
    const recorded = liveVersion(profile).oxide.expectedEntryTimestamp
    expect(recorded).toBe(manifestDoc().versions.v4.current.timestamp)
    expect(Date.parse(recorded)).not.toBe(0)
  })

  it("refuses a manifest with no current entry, so nothing unpinnable is emitted", async () => {
    const manifest = manifestDoc()
    delete manifest.versions.v4.current
    await expect(build({ manifest })).rejects.toThrow(/current/)
  })

  it("refuses a current entry without a parseable timestamp", async () => {
    const manifest = manifestDoc()
    delete manifest.versions.v4.current.timestamp
    await expect(build({ manifest })).rejects.toThrow(/timestamp/)
  })

  it("stamps deployedAt from the injected clock, not wall time", async () => {
    // A regenerated sandbox was deployed moments before it was described, so the two coincide here
    // and nowhere else — asserting the injected value is what keeps that deliberate rather than luck.
    const profile = await build()
    expect(liveVersion(profile).deployedAt).toBe("2026-08-12T09:00:00.000Z")
  })

  it("carries the registry's sandbox addresses", async () => {
    const { contracts } = liveVersion(await build())
    expect(contracts.sponsorFPC.address).toBe(SPONSOR_FPC)
    expect(contracts.obsidionFPC.address).toBe(OBSIDION_FPC)
    expect(contracts.oidcKeyRegistry.address).toBe(OIDC_KEY_REGISTRY)
    expect(contracts.claimFpc.address).toBe(CLAIM_FPC)
    expect(contracts.passwordFPC.address).toBe(PASSWORD_FPC)
  })

  it("carries an entry for every contract the wallet dereferences at boot", async () => {
    const { contracts } = liveVersion(await build())
    // The initFPC pair plus the snapshot-fed reads. A schema-valid but sparse profile boots into
    // missing addresses, which is what this pins.
    for (const name of [
      "sponsorFPC",
      "obsidionFPC",
      "oidcKeyRegistry",
      "claimFpc",
      "paylinkDirect",
      "paylinkEmail",
      "alphaAccount",
    ]) {
      const entry = contracts[name]
      expect(entry && isL2ContractEntry(entry) && entry.classId).toMatch(/^0x[0-9a-f]{64}$/)
    }
  })

  it("takes the L1 factory from the manifest, not the registry's L1 block", async () => {
    const factory = liveVersion(await build()).contracts.accountFactory
    expect(factory).toEqual({ address: ACCOUNT_FACTORY })
    // The oxide deploy patches token/portal into the registry and never a factory, so a clean
    // registry must still produce one.
    const bare = liveVersion(await build({ registry: {} })).contracts.accountFactory
    expect(bare).toEqual({ address: ACCOUNT_FACTORY })
  })

  it("carries every endpoint in the version, so it stands alone", async () => {
    const version = liveVersion(await build())
    expect(version.nodeUrl).toBe(ENDPOINTS.nodeUrl)
    expect(version.l1RpcUrl).toBe(ENDPOINTS.l1RpcUrl)
    expect(version.accountServiceUrl).toBe(ENDPOINTS.accountServiceUrl)
    expect(version.zkmoneyApiUrl).toBe(ENDPOINTS.zkmoneyApiUrl)
    expect(version.paylinkDomain).toBe(ENDPOINTS.paylinkDomain)
  })

  it("names the oxide stack from the manifest, separately from the wallet version", async () => {
    const profile = await build()
    expect(liveVersion(profile).oxide.stack).toBe("v4")
    expect(liveVersion(profile).oxide.manifestUrl).toBe(ENDPOINTS.oxideManifestUrl)
    expect(profile.shared.rollupVersion).toBe("1821665230")
  })
})

describe("contract entries", () => {
  it("excludes assertedToken by name, even with a live sandbox address", async () => {
    const registry = registryDoc()
    expect(registry[CONTRACT_SERVICE_VERSION].assertedToken.address.sandbox).toBe(L2_TOKEN)
    const { contracts } = liveVersion(await build({ registry }))
    expect(contracts.assertedToken).toBeUndefined()
    expect(Object.values(contracts).map((entry) => entry.address)).not.toContain(L2_TOKEN)
  })

  it("omits a contract the registry does not carry", async () => {
    const registry = registryDoc()
    delete registry[CONTRACT_SERVICE_VERSION].passwordFPC
    const { contracts } = liveVersion(await build({ registry }))
    expect(contracts.passwordFPC).toBeUndefined()
  })

  it("treats an empty-string per-network address as absent", async () => {
    const registry = registryDoc()
    registry[CONTRACT_SERVICE_VERSION].passwordFPC.address.sandbox = ""
    const { contracts } = liveVersion(await build({ registry }))
    expect(contracts.passwordFPC).toBeUndefined()
  })

  it("resolves ClaimFPC's network-scoped policy manifest into meta", async () => {
    const { contracts } = liveVersion(await build())
    // Profile mode serves meta verbatim, so the sandbox entry must already be unwrapped.
    const claimFpc = contracts.claimFpc
    expect(claimFpc && isL2ContractEntry(claimFpc) && claimFpc.meta?.policyManifest).toEqual(
      POLICY_MANIFEST,
    )
    expect(claimFpc && isL2ContractEntry(claimFpc) && claimFpc.meta?.configHash).toBe(L2("c"))
  })

  it("computes paylink class ids from the artifact resolver", async () => {
    const resolver = classIds()
    const { contracts } = liveVersion(await build({ classIdFor: resolver }))
    const direct = contracts.paylinkDirect
    const email = contracts.paylinkEmail
    expect(direct && isL2ContractEntry(direct) && direct.classId).toBe(
      await resolver("paylink_direct/paylink_direct-PaylinkDirect.json"),
    )
    expect(email && isL2ContractEntry(email) && email.classId).toBe(
      await resolver("paylink_email/paylink_email-PaylinkEmail.json"),
    )
    // Deployed per link, so class-only by design.
    expect(direct?.address).toBeUndefined()
    expect(email?.address).toBeUndefined()
  })

  it("warns about a registry contract with no profile entry", async () => {
    const registry = registryDoc()
    registry[CONTRACT_SERVICE_VERSION].fpcUSDContract = {
      address: { testnet: "", mainnet: "", sandbox: L2("d") },
      artifactHash: "",
    }
    const warn = vi.fn()
    await build({ registry, warn })
    expect(warn.mock.calls.flat().join("\n")).toContain("fpcUSDContract")
  })
})

describe("failure modes", () => {
  it("fails when a boot-dereferenced artifact is missing", async () => {
    const missing = build({ classIdFor: classIds(["paylink_email"]) })
    await expect(missing).rejects.toThrow(/paylink_email/)
  })

  it("omits a non-boot contract whose artifact is missing, with a warning", async () => {
    const warn = vi.fn()
    const profile = await build({ classIdFor: classIds(["password_fpc"]), warn })
    expect(liveVersion(profile).contracts.passwordFPC).toBeUndefined()
    expect(warn.mock.calls.flat().join("\n")).toContain("passwordFPC")
  })

  it("fails on a malformed manifest", async () => {
    await expect(build({ manifest: {} })).rejects.toThrow()
    await expect(build({ manifest: { schemaVersion: "3", versions: {} } })).rejects.toThrow(
      /exactly one versions entry/,
    )
  })

  it("fails when the manifest has no account factory", async () => {
    const manifest = manifestDoc()
    delete manifest.shared.accountFactory
    await expect(build({ manifest })).rejects.toThrow(/accountFactory/)
  })

  it("blames the manifest for a missing rollupVersion, not the generated document", async () => {
    const manifest = manifestDoc()
    delete manifest.versions.v4.current.rollupVersion
    await expect(build({ manifest })).rejects.toThrow(/manifest has no numeric rollupVersion/)
  })
})

describe("sandbox endpoints", () => {
  it("defaults to the local stack and reads the generated account-service port", () => {
    const dir = mkdtempSync(join(tmpdir(), "config-service-endpoints-"))
    const envFile = join(dir, ".env.sandbox")
    writeFileSync(envFile, "ENABLED_SERVICES=domain\nPORT=5160\nIS_TEST_MODE=true\n")

    expect(sandboxEndpoints({}, envFile)).toEqual({
      nodeUrl: "http://localhost:8080",
      l1RpcUrl: "http://localhost:8545",
      accountServiceUrl: "http://localhost:5160",
      zkmoneyApiUrl: "http://localhost:5090",
      paylinkDomain: "https://paylink.zk.money",
      oxideManifestUrl: "http://localhost:8083/oxide/sandbox.json",
    })
    expect(sandboxEndpoints({}, join(dir, "absent")).accountServiceUrl).toBe(
      "http://localhost:5060",
    )
  })
})
