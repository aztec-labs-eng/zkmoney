import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  extractOxideAddresses,
  applyOxideAddresses,
  syncFromOxide,
  DEFAULT_TARGET_NETWORK,
  resolveTargetNetwork,
  type OxideAddresses,
} from "../sync-from-oxide.js"
import { Network } from "@obsidion/core/constants"
// The canonical runtime extractor lives in the aztec-free leaf (@obsidion/core),
// so a TEST may import it for a direct cross-extractor comparison even though the
// tsx-run sync script deliberately keeps its own narrow copy.
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

const L1_TOKEN = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const L1_PORTAL = "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1"
const L2_TOKEN = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"
const ENCLAVE_URL = "http://54.235.34.228:8080/rpc"

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "2",
    versions: {
      v4: { current: { portal: L1_PORTAL, token: L1_TOKEN, l2Token: L2_TOKEN, enclaveUrl: ENCLAVE_URL } },
    },
    ...overrides,
  }
}

// Mirrors the served file's shape: a CONTRACT_SERVICE_VERSION ("0.0.3") block
// plus the separate l1Addresses block, with the full set of non-oxide entries
// that must survive untouched.
function deployedFixture(): Record<string, unknown> {
  return {
    "0.0.3": {
      adminAccount: { address: { testnet: "0xadmin", mainnet: "", sandbox: "" }, artifactHash: "0xaaa" },
      sponsorFPC: { address: { testnet: "0xsponsor", mainnet: "", sandbox: "" }, artifactHash: "0xsss" },
      obsidionFPC: { address: { testnet: "0xobsidion", mainnet: "", sandbox: "" }, artifactHash: "0xooo" },
      oidcKeyRegistry: { address: { testnet: "0xemail", mainnet: "", sandbox: "" }, artifactHash: "0xeee" },
      assertedToken: { address: { testnet: "0xstale", mainnet: "", sandbox: "" }, artifactHash: "" },
      USDC: { address: { testnet: "0xstale", mainnet: "", sandbox: "" }, artifactHash: "" },
      passwordFPC: { address: { testnet: "0xfpc", mainnet: "", sandbox: "" }, artifactHash: "0xbbb" },
    },
    l1Addresses: {
      testnet: { token: "0xoldtoken", portal: "0xoldportal", factory: "0xfactory" },
      mainnet: { token: "", portal: "" },
    },
  }
}

// A prod-shaped manifest the mainnet strict preflight (extractOxideEnvTuple) accepts:
// full required-field set + numeric rollupVersion + a matching gitSha.
const PROD_SHA = "3e22bc848458039c94b406de93075581e00177e5"
function prodManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "2",
    shared: {
      token: L1_TOKEN,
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
          portal: L1_PORTAL,
          l2Token: L2_TOKEN,
          enclaveUrl: ENCLAVE_URL,
          rollupVersion: "4127419662",
          pool: "0x1111111111111111111111111111111111111111",
          l2SipaBroadcaster: "0x2222222222222222222222222222222222222222222222222222222222222222",
        },
      },
    },
    ...overrides,
  }
}

describe("extractOxideAddresses", () => {
  it("lifts the oxide-owned address values for the pinned version (enclaveUrl ignored)", () => {
    expect(extractOxideAddresses(manifest(), "v4")).toEqual<OxideAddresses>({
      token: L1_TOKEN,
      portal: L1_PORTAL,
      l2Token: L2_TOKEN,
    })
  })

  it("rejects a non-object manifest", () => {
    expect(() => extractOxideAddresses(null, "v4")).toThrow(/not an object/)
    expect(() => extractOxideAddresses("nope", "v4")).toThrow(/not an object/)
  })

  it("rejects an unsupported schema version", () => {
    expect(() => extractOxideAddresses(manifest({ schemaVersion: "1" }), "v4")).toThrow(/schemaVersion/)
    expect(() => extractOxideAddresses(manifest({ schemaVersion: 2 }), "v4")).toThrow(/schemaVersion/)
  })

  it("accepts schema v3", () => {
    const out = extractOxideAddresses(manifest({ schemaVersion: "3" }), "v4")
    expect(out).toEqual({ token: L1_TOKEN, portal: L1_PORTAL, l2Token: L2_TOKEN })
  })

  it("rejects a missing version entry (never auto-follows to another version)", () => {
    expect(() => extractOxideAddresses(manifest(), "v5")).toThrow(/no entry for version/)
  })

  it("rejects a missing current block", () => {
    const m = manifest({ versions: { v4: {} } })
    expect(() => extractOxideAddresses(m, "v4")).toThrow(/current is missing/)
  })

  it("rejects malformed or missing addresses", () => {
    const bad = (field: string, value: unknown) => {
      const m = manifest({
        versions: {
          v4: { current: { portal: L1_PORTAL, token: L1_TOKEN, l2Token: L2_TOKEN, enclaveUrl: ENCLAVE_URL, [field]: value } },
        },
      })
      return () => extractOxideAddresses(m, "v4")
    }
    expect(bad("token", "0x123")).toThrow(/token/)
    expect(bad("token", undefined)).toThrow(/token/)
    expect(bad("portal", "not-hex")).toThrow(/portal/)
    expect(bad("l2Token", L1_TOKEN)).toThrow(/l2Token/) // 20-byte value in a 32-byte slot
    expect(bad("token", L2_TOKEN)).toThrow(/token/) // 32-byte value in a 20-byte slot
  })

  it("tolerates a tuple without enclaveUrl (the runtime client owns that field now)", () => {
    const noEnclave = manifest({
      versions: { v4: { current: { portal: L1_PORTAL, token: L1_TOKEN, l2Token: L2_TOKEN } } },
    })
    expect(extractOxideAddresses(noEnclave, "v4")).toEqual<OxideAddresses>({
      token: L1_TOKEN,
      portal: L1_PORTAL,
      l2Token: L2_TOKEN,
    })
  })
})

describe("extractOxideAddresses — top-level shared block (dev.json)", () => {
  // dev.json relocated the deployment-wide token into a top-level `shared`
  // block; the per-version `current` no longer carries it. The flat layout
  // (token in `current`, no `shared`) is exercised by the inline manifest()
  // helper above — these cover the relocated shape and its fail-closed paths.
  const devShape = (sharedOverrides: Record<string, unknown> = {}) =>
    manifest({
      shared: { token: L1_TOKEN, ...sharedOverrides },
      versions: { v4: { current: { portal: L1_PORTAL, l2Token: L2_TOKEN, enclaveUrl: ENCLAVE_URL } } },
    })

  it("sources token from the shared block when current omits it", () => {
    expect(extractOxideAddresses(devShape(), "v4")).toEqual<OxideAddresses>({
      token: L1_TOKEN,
      portal: L1_PORTAL,
      l2Token: L2_TOKEN,
    })
  })

  it("throws on a malformed shared.token", () => {
    expect(() => extractOxideAddresses(devShape({ token: "0x123" }), "v4")).toThrow(/token/)
  })

  it("throws when token is absent from both shared and current", () => {
    const m = manifest({
      shared: {},
      versions: { v4: { current: { portal: L1_PORTAL, l2Token: L2_TOKEN } } },
    })
    expect(() => extractOxideAddresses(m, "v4")).toThrow(/token/)
  })

  it("ignores a stray shared.portal — portal/l2Token are per-version current", () => {
    const m = manifest({
      shared: { token: L1_TOKEN, portal: "0xdeadbeef00000000000000000000000000000000" },
      versions: { v4: { current: { portal: L1_PORTAL, l2Token: L2_TOKEN } } },
    })
    expect(extractOxideAddresses(m, "v4").portal).toBe(L1_PORTAL)
  })
})

describe("validator parity with the canonical runtime extractor", () => {
  // The CANONICAL manifest fixture lives in the contracts test suite (the
  // runtime client's validation is the canonical copy; this script keeps a
  // narrower mirror). Reading the same file from both suites is the tripwire
  // that keeps the two extractors from silently diverging.
  const CANONICAL_FIXTURE = join(
    __dirname,
    "../../../contracts/test/oxide/fixtures/manifest.json",
  )

  it("agrees with the canonical runtime extractor on the shared address fields", () => {
    const canonical = JSON.parse(readFileSync(CANONICAL_FIXTURE, "utf8"))
    const lifted = extractOxideAddresses(canonical, "v4")
    // Compare the narrow backend extractor DIRECTLY against the canonical one
    // (not against values re-derived from the JSON): if the two ever disagree on
    // a shared address field — sourcing, normalization, future fields — this
    // fails. That direct comparison is the real anti-divergence tripwire.
    const { tuple } = extractOxideEnvTuple(canonical, "v4")
    expect(lifted).toEqual<OxideAddresses>({
      token: tuple.token,
      portal: tuple.portal,
      l2Token: tuple.l2Token,
    })
  })
})

describe("applyOxideAddresses", () => {
  const oxide: OxideAddresses = { token: L1_TOKEN, portal: L1_PORTAL, l2Token: L2_TOKEN }

  it("patches exactly the oxide-owned address fields and emits NO enclave section", () => {
    const out = applyOxideAddresses(deployedFixture(), oxide) as any
    expect(out.l1Addresses.testnet.token).toBe(L1_TOKEN)
    expect(out.l1Addresses.testnet.portal).toBe(L1_PORTAL)
    expect(out["0.0.3"].assertedToken.address.testnet).toBe(L2_TOKEN)
    // The legacy USDC entry (pre-cleanup last-good file) is left untouched —
    // it is no longer a contract identity and nothing patches or reads it.
    expect(out["0.0.3"].USDC.address.testnet).toBe("0xstale")
    expect(out.enclave).toBeUndefined()
  })

  it("deletes a legacy enclave section ENTIRELY (all network slots, not just testnet)", () => {
    const withEnclave = {
      ...deployedFixture(),
      enclave: { testnet: { url: ENCLAVE_URL }, mainnet: { url: "https://main/rpc" } },
    }
    const out = applyOxideAddresses(withEnclave, oxide) as any
    expect(out.enclave).toBeUndefined()
    expect(Object.keys(out)).not.toContain("enclave")
  })

  it("leaves every non-oxide field untouched", () => {
    const out = applyOxideAddresses(deployedFixture(), oxide) as any
    expect(out.l1Addresses.testnet.factory).toBe("0xfactory")
    expect(out["0.0.3"].adminAccount.address.testnet).toBe("0xadmin")
    expect(out["0.0.3"].adminAccount.artifactHash).toBe("0xaaa")
    expect(out["0.0.3"].sponsorFPC.address.testnet).toBe("0xsponsor")
    expect(out["0.0.3"].obsidionFPC.address.testnet).toBe("0xobsidion")
    expect(out["0.0.3"].oidcKeyRegistry.address.testnet).toBe("0xemail")
    expect(out["0.0.3"].passwordFPC.address.testnet).toBe("0xfpc")
    // assertedToken/USDC artifactHash (an oxide-adjacent field) is preserved; only .address.testnet changes.
    expect(out["0.0.3"].assertedToken.artifactHash).toBe("")
    // Same top-level keys; nothing dropped or added (and no enclave section).
    expect(Object.keys(out).sort()).toEqual(["0.0.3", "l1Addresses"])
    expect(Object.keys(out["0.0.3"]).sort()).toEqual(
      ["USDC", "adminAccount", "assertedToken", "obsidionFPC", "oidcKeyRegistry", "passwordFPC", "sponsorFPC"].sort(),
    )
  })

  it("does not mutate the input", () => {
    const input = deployedFixture()
    const snapshot = JSON.stringify(input)
    applyOxideAddresses(input, oxide)
    expect(JSON.stringify(input)).toBe(snapshot)
  })

  it("fails closed when the contract-version block is absent", () => {
    const broken = { l1Addresses: { testnet: { token: "", portal: "" } } }
    expect(() => applyOxideAddresses(broken, oxide)).toThrow(/version block/)
  })

  it("fails closed when l1Addresses.testnet is absent", () => {
    const broken = { "0.0.3": deployedFixture()["0.0.3"] }
    expect(() => applyOxideAddresses(broken as Record<string, unknown>, oxide)).toThrow(/l1Addresses/)
  })
})

describe("syncFromOxide", () => {
  let dir: string
  let registryPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "addr-registry-"))
    registryPath = join(dir, "deployed-contracts.json")
    writeFileSync(registryPath, JSON.stringify(deployedFixture(), null, 2))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const okFetch = (body: unknown): typeof fetch =>
    (async () => ({ ok: true, status: 200, json: async () => body }) as Response) as unknown as typeof fetch

  it("fetches, patches, and writes atomically", async () => {
    const applied = await syncFromOxide({
      registryUrl: "https://oxide.example/testnet.json",
      version: "v4",
      registryPath,
      fetchImpl: okFetch(manifest()),
    })
    expect(applied).toEqual({ token: L1_TOKEN, portal: L1_PORTAL, l2Token: L2_TOKEN })

    const written = JSON.parse(readFileSync(registryPath, "utf8"))
    expect(written.l1Addresses.testnet.token).toBe(L1_TOKEN)
    expect(written.l1Addresses.testnet.portal).toBe(L1_PORTAL)
    expect(written["0.0.3"].assertedToken.address.testnet).toBe(L2_TOKEN)
    expect(written["0.0.3"].USDC.address.testnet).toBe("0xstale") // legacy entry, untouched
    expect(written["0.0.3"].passwordFPC.address.testnet).toBe("0xfpc")
    expect(written.enclave).toBeUndefined()
    // no temp file left behind
    expect(readdirSync(dir)).toEqual(["deployed-contracts.json"])
  })

  it("leaves the last-good file untouched on a non-OK fetch", async () => {
    const before = readFileSync(registryPath, "utf8")
    const failFetch = (async () => ({ ok: false, status: 502, json: async () => ({}) }) as Response) as unknown as typeof fetch
    await expect(
      syncFromOxide({ registryUrl: "https://x/testnet.json", version: "v4", registryPath, fetchImpl: failFetch }),
    ).rejects.toThrow(/HTTP 502/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
    expect(readdirSync(dir)).toEqual(["deployed-contracts.json"])
  })

  it("leaves the last-good file untouched when the fetch throws (e.g. timeout)", async () => {
    const before = readFileSync(registryPath, "utf8")
    const throwingFetch = (async () => {
      throw new Error("The operation was aborted due to timeout")
    }) as unknown as typeof fetch
    await expect(
      syncFromOxide({ registryUrl: "https://x/testnet.json", version: "v4", registryPath, fetchImpl: throwingFetch }),
    ).rejects.toThrow(/timeout/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
    expect(readdirSync(dir)).toEqual(["deployed-contracts.json"])
  })

  it("leaves the last-good file untouched on a malformed manifest", async () => {
    const before = readFileSync(registryPath, "utf8")
    await expect(
      syncFromOxide({
        registryUrl: "https://x/testnet.json",
        version: "v4",
        registryPath,
        fetchImpl: okFetch(manifest({ versions: { v4: { current: { portal: L1_PORTAL, token: "0xbad", l2Token: L2_TOKEN } } } })),
      }),
    ).rejects.toThrow(/token/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
    expect(existsSync(registryPath)).toBe(true)
    expect(readdirSync(dir)).toEqual(["deployed-contracts.json"])
  })

  it("defaults to the testnet slot", () => {
    expect(DEFAULT_TARGET_NETWORK).toBe(Network.TESTNET)
  })

  it("SYNC_TARGET_NETWORK=mainnet patches the mainnet slot with a valid prod manifest", async () => {
    const applied = await syncFromOxide({
      registryUrl: "https://oxide.example/prod.json",
      version: "v4",
      registryPath,
      targetNetwork: Network.MAINNET,
      expectedGitSha: PROD_SHA,
      fetchImpl: okFetch(prodManifest()),
    })
    expect(applied).toEqual({ token: L1_TOKEN, portal: L1_PORTAL, l2Token: L2_TOKEN })

    const written = JSON.parse(readFileSync(registryPath, "utf8"))
    expect(written.l1Addresses.mainnet.token).toBe(L1_TOKEN)
    expect(written.l1Addresses.mainnet.portal).toBe(L1_PORTAL)
    expect(written["0.0.3"].assertedToken.address.mainnet).toBe(L2_TOKEN)
    // testnet slot is left exactly as it was — only the mainnet slot moved.
    expect(written.l1Addresses.testnet.token).toBe("0xoldtoken")
    expect(written["0.0.3"].assertedToken.address.testnet).toBe("0xstale")
  })

  it("mainnet preflight fails closed on a gitSha mismatch (nothing written)", async () => {
    const before = readFileSync(registryPath, "utf8")
    await expect(
      syncFromOxide({
        registryUrl: "https://x/prod.json",
        version: "v4",
        registryPath,
        targetNetwork: Network.MAINNET,
        expectedGitSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        fetchImpl: okFetch(prodManifest()),
      }),
    ).rejects.toThrow(/gitSha/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
  })

  it("mainnet sync fails closed without OXIDE_EXPECTED_GIT_SHA", async () => {
    const before = readFileSync(registryPath, "utf8")
    await expect(
      syncFromOxide({
        registryUrl: "https://x/prod.json",
        version: "v4",
        registryPath,
        targetNetwork: Network.MAINNET,
        fetchImpl: okFetch(prodManifest()),
      }),
    ).rejects.toThrow(/OXIDE_EXPECTED_GIT_SHA/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
  })

  it("mainnet preflight fails closed on a partial (non-prod) manifest", async () => {
    const before = readFileSync(registryPath, "utf8")
    // Base tuple is valid (the narrow extractor would accept it), but the prod
    // schema fields (registry/pool/depositFeeStore/…) are absent — the strict
    // preflight rejects it before any write.
    const baseValidNonProd = {
      schemaVersion: "2",
      versions: {
        v4: {
          current: {
            version: "v4",
            gitSha: PROD_SHA,
            timestamp: "2026-06-30T14:36:14.825Z",
            portal: L1_PORTAL,
            token: L1_TOKEN,
            l2Token: L2_TOKEN,
            enclaveUrl: ENCLAVE_URL,
            rollupVersion: "4127419662",
          },
        },
      },
    }
    await expect(
      syncFromOxide({
        registryUrl: "https://x/prod.json",
        version: "v4",
        registryPath,
        targetNetwork: Network.MAINNET,
        expectedGitSha: PROD_SHA,
        fetchImpl: okFetch(baseValidNonProd),
      }),
    ).rejects.toThrow(/missing or malformed/)
    expect(readFileSync(registryPath, "utf8")).toBe(before)
  })

  it("resolveTargetNetwork: absent → testnet, unknown → throws, mainnet → mainnet", () => {
    expect(resolveTargetNetwork(undefined)).toBe(Network.TESTNET)
    expect(resolveTargetNetwork("mainnet")).toBe(Network.MAINNET)
    expect(() => resolveTargetNetwork("bogus")).toThrow(/not a valid network/)
  })
})
