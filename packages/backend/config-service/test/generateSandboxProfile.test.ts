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
} from "@obsidion/config-client"
import {
  type SandboxEndpoints,
  SANDBOX_VERSION_ID,
  buildSandboxProfile,
  sandboxEndpoints,
} from "../src/generateSandboxProfile.ts"

function liveVersion(profile: ConfigProfile): ConfigVersion {
  const entry = profile.versions[SANDBOX_VERSION_ID]
  if (!entry || !isSupportedVersion(entry)) throw new Error("expected a supported sandbox version")
  return entry
}

const L2 = (nibble: string) => `0x${nibble.repeat(64)}`
const SPONSOR_FPC = L2("1")
const OIDC_KEY_REGISTRY = L2("3")
const CLAIM_FPC = L2("4")
const PASSWORD_FPC = L2("5")
const L2_TOKEN = L2("6")
const ADMIN_ACCOUNT = L2("a")
const ACCOUNT_FACTORY = "0x1111111111111111111111111111111111111111"
const GIT_SHA = "e".repeat(40)
const PORTAL = "0x4444444444444444444444444444444444444444"
const VKEY_HASH = L2("f")

const POLICY_MANIFEST = {
  version: 2,
  depth: 6,
  rails: [
    {
      name: "registration-broadcast",
      gate: "nameClaim",
      policy: {
        root: L2("7"),
        entries: [
          { kind: 1, target: L2("8"), selector: L2("9").slice(0, 66), maxFee: "10000000000000" },
        ],
      },
    },
    {
      name: "registered",
      gate: "nameClaim",
      policy: {
        root: L2("a"),
        entries: [{ kind: 4, target: L2("0"), selector: L2("0"), maxFee: "20000000000000" }],
      },
    },
  ],
}

const classIdOf = (name: string) => {
  const seed = [...name].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 0xffff, 7)
  return `0x${seed.toString(16).padStart(4, "0").repeat(16)}`
}

function envelopeDoc(): any {
  return {
    network: "sandbox",
    slot: CONTRACT_SERVICE_VERSION,
    gitSha: GIT_SHA,
    oxide: {
      manifestUrl: "http://localhost:8083/oxide/sandbox.json",
      portal: PORTAL,
      timestamp: "2026-08-12T00:00:00.000Z",
      rollupVersion: "1821665230",
    },
    contracts: {
      adminAccount: { address: ADMIN_ACCOUNT, classId: classIdOf("adminAccount") },
      sponsorFPC: { address: SPONSOR_FPC, classId: classIdOf("sponsorFPC") },
      oidcKeyRegistry: { address: OIDC_KEY_REGISTRY, classId: classIdOf("oidcKeyRegistry") },
      passwordFPC: { address: PASSWORD_FPC, classId: classIdOf("passwordFPC") },
      claimFpc: {
        address: CLAIM_FPC,
        classId: classIdOf("claimFpc"),
        meta: { configHash: L2("c"), policyManifest: POLICY_MANIFEST },
      },
      paylinkDirect: { classId: classIdOf("paylinkDirect") },
      paylinkEmail: { classId: classIdOf("paylinkEmail") },
      obsidionAccountAlpha: { classId: classIdOf("obsidionAccountAlpha") },
    },
    vkeys: { zkJwtVkeyHash: VKEY_HASH },
  }
}

function manifestDoc(): any {
  return {
    schemaVersion: "4",
    deployments: [
      {
        schemaVersion: "1",
        label: "v4",
        portal: PORTAL,
        deployedAt: "2026-08-12T00:00:00.000Z",
        updatedAt: "2026-08-12T00:00:00.000Z",
        gitSha: "0".repeat(40),
        rollupVersion: "1821665230",
        chainId: "31337",
        token: "0x2222222222222222222222222222222222222222",
        l2Token: L2_TOKEN,
        enclaveUrl: "http://localhost:5071/rpc",
        pool: "0x5555555555555555555555555555555555555555",
        nameRegistry: "0x3333333333333333333333333333333333333333",
        accountMetadataRegistry: "0x6666666666666666666666666666666666666666",
        accountFactory: ACCOUNT_FACTORY,
      },
    ],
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
    envelope: envelopeDoc(),
    manifest: manifestDoc(),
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

  it("never expires when built with expires: false", async () => {
    const profile = await build({ expires: false })
    expect(profile.expiresAt).toBeUndefined()
    expect(() => parseConfigProfile(JSON.parse(JSON.stringify(profile)))).not.toThrow()
  })

  it("names its sole version as current", async () => {
    const profile = await build()
    expect(profile.current).toBe(SANDBOX_VERSION_ID)
    expect(profile.versions[profile.current]).toBeDefined()
  })

  it("omits the commit pin for a local oxide build", async () => {
    expect(liveVersion(await build()).oxide).not.toHaveProperty("expectedGitSha")
  })

  it("pins the entry's commit when the manifest names one", async () => {
    const manifest = manifestDoc()
    manifest.deployments[0].gitSha = "c".repeat(40)
    expect(liveVersion(await build({ manifest })).oxide.expectedGitSha).toBe("c".repeat(40))
  })

  it("refuses a manifest with no current entry, so nothing unpinnable is emitted", async () => {
    const manifest = manifestDoc()
    manifest.deployments = []
    await expect(build({ manifest })).rejects.toThrow(/no deployment for pinned portal/)
  })

  it("refuses a current entry without a parseable timestamp", async () => {
    const manifest = manifestDoc()
    delete manifest.deployments[0].updatedAt
    await expect(build({ manifest })).rejects.toThrow(/updatedAt/)
  })

  it("refuses the same portal published at another instant than the deploy read", async () => {
    const manifest = manifestDoc()
    manifest.deployments[0].updatedAt = "2026-08-12T05:00:00.000Z"
    await expect(build({ manifest })).rejects.toThrow(/re-run the deploy/)
    manifest.deployments[0].updatedAt = "2026-08-12T00:00:00.000+00:00"
    await expect(build({ manifest })).resolves.toBeDefined()
  })

  it("refuses an envelope that predates the newest sandbox deployment", async () => {
    const manifest = manifestDoc()
    manifest.deployments.push({
      ...manifest.deployments[0],
      label: "v5",
      portal: "0x" + "9".repeat(40),
    })
    await expect(build({ manifest })).rejects.toThrow(/newest sandbox deployment/)
  })

  it("reads a schema 5 manifest, its newest bridge the envelope's", async () => {
    const [entry] = manifestDoc().deployments
    const bridge = ({ portal, token, l2Token }: typeof entry) => ({ portal, token, l2Token })
    const shared = ({ portal: _p, token: _t, l2Token: _l, ...rest }: typeof entry) => rest
    const older = { ...entry, label: "v3", portal: "0x" + "9".repeat(40) }
    const manifest = {
      schemaVersion: "5",
      deployments: [older, entry].map((d) => ({ ...shared(d), bridges: [bridge(d)] })),
    }
    expect(liveVersion(await build({ manifest })).oxide.portal).toBe(PORTAL)
    manifest.deployments.reverse()
    await expect(build({ manifest })).rejects.toThrow(/newest sandbox deployment/)
  })

  it("refuses a manifest without the envelope's portal, naming it", async () => {
    const manifest = manifestDoc()
    manifest.deployments[0].portal = "0x" + "9".repeat(40)
    await expect(build({ manifest })).rejects.toThrow(new RegExp(PORTAL))
  })

  it("pins the envelope's portal and the sandbox manifest URL", async () => {
    const oxide = liveVersion(await build()).oxide
    expect(oxide.portal).toBe(PORTAL)
    expect(oxide.manifestUrl).toMatch(/\/oxide\/sandbox\.json$/)
    expect(oxide).not.toHaveProperty("stack")
  })

  it("stamps deployedAt from the injected clock, not wall time", async () => {
    const profile = await build()
    expect(liveVersion(profile).deployedAt).toBe("2026-08-12T09:00:00.000Z")
  })

  it("records the envelope's commit as the version's provenance", async () => {
    // On a warm relaunch the envelope is the prior run's — the provenance names the deploy that
    // actually produced the addresses, never the checkout regenerating the document.
    expect(liveVersion(await build()).gitSha).toBe(GIT_SHA)
  })

  it("carries the envelope's deployed addresses", async () => {
    const { contracts } = liveVersion(await build())
    expect(contracts.sponsorFPC.address).toBe(SPONSOR_FPC)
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
      "oidcKeyRegistry",
      "claimFpc",
      "paylinkDirect",
      "paylinkEmail",
      "obsidionAccountAlpha",
    ]) {
      const entry = contracts[name]
      expect(entry && isL2ContractEntry(entry) && entry.classId).toMatch(/^0x[0-9a-f]{64}$/)
    }
  })

  it("carries the envelope's vkeys, matching what the fleet compiled", async () => {
    expect(liveVersion(await build()).vkeys).toEqual({ zkJwtVkeyHash: VKEY_HASH })
  })

  it("carries every endpoint in the version, so it stands alone", async () => {
    const version = liveVersion(await build())
    expect(version.nodeUrl).toBe(ENDPOINTS.nodeUrl)
    expect(version.l1RpcUrl).toBe(ENDPOINTS.l1RpcUrl)
    expect(version.accountServiceUrl).toBe(ENDPOINTS.accountServiceUrl)
    expect(version.zkmoneyApiUrl).toBe(ENDPOINTS.zkmoneyApiUrl)
    expect(version.paylinkDomain).toBe(ENDPOINTS.paylinkDomain)
  })

  it("takes the rollup from the pinned entry, separately from the wallet version", async () => {
    const profile = await build()
    expect(liveVersion(profile).oxide.manifestUrl).toBe(ENDPOINTS.oxideManifestUrl)
    expect(profile.shared.rollupVersion).toBe("1821665230")
  })
})

describe("a cutover onto another rollup", () => {
  const SOURCE_PORTAL = "0x5555555555555555555555555555555555555555"

  async function retired(): Promise<ConfigProfile> {
    const manifest = manifestDoc()
    manifest.deployments[0].portal = SOURCE_PORTAL
    const envelope = envelopeDoc()
    envelope.oxide.portal = SOURCE_PORTAL
    return build({ envelope, manifest })
  }

  it("references the retired snapshot and names the next version current", async () => {
    const source = await retired()
    source.shared.previousGenerationProfile =
      "http://localhost:8083/profiles/sandbox-history-earlier.json"
    const retiredProfileUrl = "http://localhost:8083/profiles/sandbox-history-0-0-1.json"
    const profile = await build({
      retired: source,
      retiredProfileUrl,
      endpoints: { ...ENDPOINTS, nodeUrl: "http://localhost:8081" },
    })
    expect(() => parseConfigProfile(JSON.parse(JSON.stringify(profile)))).not.toThrow()
    expect(profile.current).toBe("0.0.2")
    expect(Object.keys(profile.versions)).toEqual(["0.0.2"])
    expect(profile.shared.previousGenerationProfile).toBe(retiredProfileUrl)
  })

  it("requires the immutable snapshot when retiring a profile", async () => {
    await expect(build({ retired: await retired() })).rejects.toThrow(/immutable profile URL/)
  })
})

describe("contract entries", () => {
  it("excludes adminAccount by name — the wallet has no ContractName for it", async () => {
    const { contracts } = liveVersion(await build())
    expect(contracts.adminAccount).toBeUndefined()
    expect(Object.values(contracts).map((entry) => entry.address)).not.toContain(ADMIN_ACCOUNT)
  })

  it("never carries oxideToken — the envelope cannot express it, the manifest supplies it", async () => {
    const { contracts } = liveVersion(await build())
    expect(contracts.oxideToken).toBeUndefined()
    expect(Object.values(contracts).map((entry) => entry.address)).not.toContain(L2_TOKEN)
  })

  it("omits a non-boot contract the envelope does not carry, with a warning", async () => {
    const envelope = envelopeDoc()
    delete envelope.contracts.passwordFPC
    const warn = vi.fn()
    const { contracts } = liveVersion(await build({ envelope, warn }))
    expect(contracts.passwordFPC).toBeUndefined()
    expect(warn.mock.calls.flat().join("\n")).toContain("passwordFPC")
  })

  it("serves ClaimFPC's config meta verbatim from the envelope", async () => {
    const { contracts } = liveVersion(await build())
    const claimFpc = contracts.claimFpc
    expect(claimFpc && isL2ContractEntry(claimFpc) && claimFpc.meta?.policyManifest).toEqual(
      POLICY_MANIFEST,
    )
    expect(claimFpc && isL2ContractEntry(claimFpc) && claimFpc.meta?.configHash).toBe(L2("c"))
  })

  it("pins paylinks by class alone, from the envelope", async () => {
    const { contracts } = liveVersion(await build())
    const direct = contracts.paylinkDirect
    const email = contracts.paylinkEmail
    expect(direct && isL2ContractEntry(direct) && direct.classId).toBe(classIdOf("paylinkDirect"))
    expect(email && isL2ContractEntry(email) && email.classId).toBe(classIdOf("paylinkEmail"))
    expect(direct?.address).toBeUndefined()
    expect(email?.address).toBeUndefined()
  })

  it("warns about an envelope contract with no profile entry", async () => {
    const envelope = envelopeDoc()
    envelope.contracts.fpcUSDContract = { address: L2("d"), classId: classIdOf("fpcUSDContract") }
    const warn = vi.fn()
    await build({ envelope, warn })
    expect(warn.mock.calls.flat().join("\n")).toContain("fpcUSDContract")
  })
})

describe("failure modes", () => {
  it("fails closed on an envelope that does not validate", async () => {
    await expect(build({ envelope: {} })).rejects.toThrow(/envelope is invalid/)
    const torn = envelopeDoc()
    torn.contracts.sponsorFPC = { address: "0x1234" }
    await expect(build({ envelope: torn })).rejects.toThrow(/envelope is invalid/)
  })

  it("fails on an envelope from another network", async () => {
    const envelope = envelopeDoc()
    envelope.network = "testnet"
    await expect(build({ envelope })).rejects.toThrow(/sandbox-only/)
  })

  it("fails on an envelope slot this checkout's clients cannot read", async () => {
    const envelope = envelopeDoc()
    envelope.slot = "9.9.9"
    await expect(build({ envelope })).rejects.toThrow(/CONTRACT_SERVICE_VERSION/)
  })

  it("fails when a boot-dereferenced contract is missing from the envelope", async () => {
    const envelope = envelopeDoc()
    delete envelope.contracts.paylinkEmail
    await expect(build({ envelope })).rejects.toThrow(/paylinkEmail/)
  })

  it("fails closed when the claimFpc entry carries no config meta", async () => {
    const envelope = envelopeDoc()
    delete envelope.contracts.claimFpc.meta
    await expect(build({ envelope })).rejects.toThrow(/claimFpc\.meta/)
  })

  it("fails closed when the claimFpc meta is half-populated", async () => {
    const noPolicy = envelopeDoc()
    delete noPolicy.contracts.claimFpc.meta.policyManifest
    await expect(build({ envelope: noPolicy })).rejects.toThrow(/policyManifest/)
    const noHash = envelopeDoc()
    delete noHash.contracts.claimFpc.meta.configHash
    await expect(build({ envelope: noHash })).rejects.toThrow(/claimFpc\.meta/)
  })

  it("fails on a malformed manifest", async () => {
    await expect(build({ manifest: {} })).rejects.toThrow()
    await expect(build({ manifest: { schemaVersion: "3", versions: {} } })).rejects.toThrow(
      /schemaVersion|deployment/,
    )
  })

  it("blames the manifest for a missing rollupVersion, not the generated document", async () => {
    const manifest = manifestDoc()
    delete manifest.deployments[0].rollupVersion
    await expect(build({ manifest })).rejects.toThrow(/rollupVersion/)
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

describe("assets", () => {
  const SKY_PORTAL = "0x7777777777777777777777777777777777777777"
  const SUSDS = "0x8888888888888888888888888888888888888888"
  const SKY_FACTORY = "0x9999999999999999999999999999999999999999"
  /** One schema 5 deployment: the sUSDS bridge, then the envelope's DAI bridge. */
  const twoBridges = () => {
    const { portal, token, l2Token, ...shared } = manifestDoc().deployments[0]
    return {
      schemaVersion: "5",
      deployments: [
        {
          ...shared,
          features: {
            "fea-sky-v4": {
              project: "sky",
              bridges: { sUsds: "brg-susds-v4" },
              contracts: { skyEscrowFactory: SKY_FACTORY },
            },
          },
          bridges: [
            { portal: SKY_PORTAL, token: SUSDS, l2Token: L2("b"), gitSha: "d".repeat(40) },
            { portal, token, l2Token },
          ],
        },
      ],
    }
  }
  const readSymbol = vi.fn(async (token: string) => (token === SUSDS ? "sUSDS" : "?"))

  it("lists the pinned DAI deployment", async () => {
    expect(liveVersion(await build()).assets).toEqual([{ symbol: "DAI", portal: PORTAL }])
  })

  it("lists every bridge of the pinned deployment by its token's symbol, and its features' contracts", async () => {
    const version = liveVersion(await build({ manifest: twoBridges(), readSymbol }))
    expect(version.oxide.portal).toBe(PORTAL)
    expect(version.assets).toEqual([
      { symbol: "DAI", portal: PORTAL },
      { symbol: "sUSDS", portal: SKY_PORTAL, expectedGitSha: "d".repeat(40) },
    ])
    expect(readSymbol).toHaveBeenCalledWith(SUSDS)
    expect(version.contracts.skyEscrowFactory).toEqual({ address: SKY_FACTORY })
  })

  it("lists a usable Sky feature as a holding, whatever id the deployer gave it", async () => {
    const manifest = twoBridges()
    const [deployment] = manifest.deployments
    const [sky, dai] = deployment!.bridges
    deployment!.bridges = [
      { ...sky!, bridgeId: "brg-susds-v4" },
      { ...dai!, bridgeId: "brg-dai-v4" },
    ] as typeof deployment.bridges
    deployment!.features["savings"] = {
      project: "sky",
      bridges: { sUsds: "brg-susds-v4", dai: "brg-dai-v4" },
      contracts: {
        skyEscrowFactory: SKY_FACTORY,
        skyWithdrawalExecutor: "0x5555555555555555555555555555555555555555",
      },
    } as (typeof deployment.features)[string]
    expect(liveVersion(await build({ manifest, readSymbol })).holdings).toEqual(["savings"])
  })

  /** {@link twoBridges} with its Sky feature usable, under the id `fea-sky-<label>`. */
  const skyListed = () => {
    const manifest = twoBridges()
    const [deployment] = manifest.deployments
    const [sky, dai] = deployment!.bridges
    deployment!.bridges = [
      { ...sky!, bridgeId: "brg-susds-v4" },
      { ...dai!, bridgeId: "brg-dai-v4" },
    ] as typeof deployment.bridges
    deployment!.features = {
      [`fea-sky-${deployment!.label}`]: {
        project: "sky",
        bridges: { sUsds: "brg-susds-v4", dai: "brg-dai-v4" },
        contracts: {
          skyEscrowFactory: SKY_FACTORY,
          skyWithdrawalExecutor: "0x5555555555555555555555555555555555555555",
        },
      },
    } as typeof deployment.features
    return { manifest, id: `fea-sky-${deployment!.label}` }
  }

  const FACTS = {
    yieldFrom: "Yield",
    moveBack: "Any time",
    risk: "Low",
    provider: "Sky",
    terms: [{ label: "Terms of Use", url: "https://example.com/terms" }],
  }

  it("names each listed holding with its words, found by its id without the label", async () => {
    const { manifest, id } = skyListed()
    const words = { rateName: "Sky Savings Rate", new: true, ...FACTS }
    const holdingCopy = { "fea-sky": words, "fea-vault-other": { rateName: "Other", ...FACTS } }
    const version = liveVersion(await build({ manifest, readSymbol, holdingCopy }))
    expect(version.holdingCopy).toEqual({ [id]: words })
  })

  it("refuses a listed holding without words", async () => {
    const { manifest, id } = skyListed()
    await expect(
      build({
        manifest,
        readSymbol,
        holdingCopy: { "fea-vault-other": { rateName: "Other", ...FACTS } },
      }),
    ).rejects.toThrow(id)
  })

  it("lists no holding without a usable Sky feature, and warns of the one it leaves out", async () => {
    expect(liveVersion(await build()).holdings).toBeUndefined()
    const warn = vi.fn()
    const version = liveVersion(await build({ manifest: twoBridges(), readSymbol, warn }))
    expect(version.holdings).toBeUndefined()
    expect(warn.mock.calls.flat().some((m) => /fea-sky-v4.*holding\.missingRole/.test(m))).toBe(
      true,
    )
  })

  it("leaves out the bridges of another deployment", async () => {
    const manifest = twoBridges()
    const [deployment] = manifest.deployments
    const [sky, dai] = deployment!.bridges
    manifest.deployments = [
      { ...deployment!, label: "sky", features: {}, bridges: [sky!] },
      { ...deployment!, features: {}, bridges: [dai!] },
    ]
    expect(liveVersion(await build({ manifest })).assets).toEqual([
      { symbol: "DAI", portal: PORTAL },
    ])
  })

  it("refuses other bridges it cannot name", async () => {
    await expect(build({ manifest: twoBridges() })).rejects.toThrow(/symbols/)
  })

  /** {@link twoBridges} with a fee token, and the Sky bridge paid in it over its sUSDS underlying. */
  const legacySky = () => {
    const manifest = twoBridges()
    const [deployment] = manifest.deployments
    const [sky, dai] = deployment!.bridges
    deployment!.feeToken = dai!.token
    deployment!.bridges = [{ ...sky!, underlying: SUSDS, token: dai!.token }, dai!]
    return manifest
  }

  it("names a bridge by its underlying's symbol", async () => {
    const version = liveVersion(await build({ manifest: legacySky(), readSymbol }))
    expect(version.assets?.map((asset) => asset.symbol)).toEqual(["DAI", "sUSDS"])
  })

  it("refuses an envelope that pins another bridge than the fee token's", async () => {
    const envelope = envelopeDoc()
    envelope.oxide.portal = SKY_PORTAL
    await expect(build({ envelope, manifest: legacySky(), readSymbol })).rejects.toThrow(
      /not the fee-token bridge/,
    )
  })
})

describe("investing assets", () => {
  const SKY_PORTAL = "0x7777777777777777777777777777777777777777"
  const ASSET_PORTAL = "0x8888888888888888888888888888888888888888"
  const ASSET_TOKEN = "0x9999999999999999999999999999999999999999"
  const FEED = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  const ID = "invest-sasset-v4"
  const WORDS = {
    name: "Sandbox Asset",
    symbol: "SAST",
    about: "A test asset",
    priceFrom: "A sandbox feed",
    risk: "Test funds only",
  }

  /** Sky's savings, listed, and a bridge of an investing asset beside an executor with `adapters`. */
  const withAsset = (adapters: Record<string, string> = {}) => {
    const { portal, token, l2Token, ...shared } = manifestDoc().deployments[0]
    return {
      schemaVersion: "5",
      deployments: [
        {
          ...shared,
          features: {
            "fea-sky-v4": {
              project: "sky",
              bridges: { sUsds: "brg-susds-v4", dai: "brg-dai-v4" },
              contracts: {
                skyEscrowFactory: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                skyWithdrawalExecutor: "0xcccccccccccccccccccccccccccccccccccccccc",
              },
            },
            "fea-multistep-v4": {
              project: "multistep",
              bridges: {},
              contracts: {
                multiStepExecutor: "0xdddddddddddddddddddddddddddddddddddddddd",
                portalDepositAdapter: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
                ...adapters,
              },
            },
          },
          bridges: [
            {
              portal: SKY_PORTAL,
              token: L2("b").slice(0, 42),
              l2Token: L2("b"),
              bridgeId: "brg-susds-v4",
            },
            {
              portal: ASSET_PORTAL,
              token: ASSET_TOKEN,
              l2Token: L2("c"),
              bridgeId: "brg-sasset-v4",
            },
            { portal, token, l2Token, bridgeId: "brg-dai-v4" },
          ],
        },
      ],
    }
  }
  const asset = {
    id: ID,
    portal: ASSET_PORTAL,
    base: PORTAL,
    conversion: "None",
    price: { kind: "chainlink", feed: FEED },
  }
  const readSymbol = async (token: string) => (token === ASSET_TOKEN ? "SAST" : "sUSDS")
  const investBuild = (overrides: Partial<Parameters<typeof buildSandboxProfile>[0]> = {}) =>
    build({
      manifest: withAsset(),
      readSymbol,
      invest: [asset],
      investCopy: { "invest-sasset": WORDS },
      ...overrides,
    })

  it("lists each asset under portals.invest, beside Main and the savings it already lists", async () => {
    const version = liveVersion(await investBuild())
    expect(version.portals).toEqual({
      main: [PORTAL],
      savings: [{ id: "fea-sky-v4", portal: SKY_PORTAL, base: PORTAL, conversion: "DaiUsds" }],
      invest: [asset],
    })
    expect(version.holdings).toEqual(["fea-sky-v4"])
    expect(version.invest).toEqual([ID])
    expect(version.investCopy).toEqual({ [ID]: WORDS })
  })

  it("names no asset for an investing asset's bridge, which may hold Main's token", async () => {
    const version = liveVersion(await investBuild())
    expect(version.assets?.map(({ portal }) => portal)).toEqual([PORTAL, SKY_PORTAL])
  })

  it("lists no asset off the pinned deployment, and keeps Main and the savings it lists", async () => {
    const elsewhere = { ...asset, portal: "0x1212121212121212121212121212121212121212" }
    for (const invest of [[], [elsewhere]]) {
      const version = liveVersion(await investBuild({ invest }))
      expect(version.portals).toEqual({
        main: [PORTAL],
        savings: [{ id: "fea-sky-v4", portal: SKY_PORTAL, base: PORTAL, conversion: "DaiUsds" }],
      })
      expect(version).not.toHaveProperty("invest")
      expect(version).not.toHaveProperty("investCopy")
      expect(version.holdings).toEqual(["fea-sky-v4"])
    }
  })

  it("leaves out an asset the wallet would refuse, and warns of it", async () => {
    const warn = vi.fn()
    const unpriced = { ...asset, price: { kind: "pyth", feed: FEED } }
    const version = liveVersion(await investBuild({ invest: [unpriced], warn }))
    expect(version).not.toHaveProperty("invest")
    expect(warn.mock.calls.flat().some((m) => m.includes(`${ID} (holding.unsupported`))).toBe(true)
  })

  it("lists an asset only once the executor has its conversion's adapter", async () => {
    const usds = { ...asset, conversion: "DaiUsds" }
    const warn = vi.fn()
    const without = liveVersion(await investBuild({ invest: [usds], warn }))
    expect(without).not.toHaveProperty("invest")
    expect(warn).toHaveBeenCalledWith(
      `sandbox profile: leaving out the holding ${ID} ` +
        "(holding.unusableAddress: fea-multistep-v4 skyConverterAdapter)",
    )
    const skyConverterAdapter = "0x1313131313131313131313131313131313131313"
    const manifest = withAsset({ skyConverterAdapter })
    const listed = liveVersion(await investBuild({ manifest, invest: [usds] }))
    expect(listed.invest).toEqual([ID])
    expect(listed.portals?.invest).toEqual([usds])
  })

  it("refuses a listed asset without words", async () => {
    await expect(investBuild({ investCopy: {} })).rejects.toThrow(/invest-sasset.*no words/)
  })
})
