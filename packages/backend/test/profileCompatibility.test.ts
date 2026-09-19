import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { parseConfigProfile } from "@obsidion/config-client"
import {
  assertCompatible,
  domainOwnerKeySource,
  selectPinnedDeployment,
  withoutUrlCredentials,
  type DeploymentFacts,
} from "../src/profileCompatibility.js"

const PORTAL = "0x" + "01".repeat(20)
const FACTORY = "0x" + "02".repeat(20)
const REGISTRY = "0x" + "03".repeat(20)
const NAME_PORTAL = "0x" + "04".repeat(20)
const OTHER_L1 = "0x" + "09".repeat(20)
const AZTEC_REGISTRY = "0x" + "0e".repeat(20)
const AZTEC_ROLLUP = "0x" + "0f".repeat(20)
const CLAIM_FPC = "0x" + "0c".repeat(32)
const CLAIM_FPC_CLASS = "0x" + "1c".repeat(32)
const CONFIG_HASH = "0x" + "3c".repeat(32)
const L2_TOKEN = "0x" + "0a".repeat(32)
const TOKEN_CLASS = "0x" + "1a".repeat(32)
const L2_BROADCASTER = "0x" + "0b".repeat(32)
const BROADCASTER_CLASS = "0x" + "1b".repeat(32)
const OTHER = "0x" + "ff".repeat(32)
const OWNER_KEY = "0x04" + "0d".repeat(64)
const OXIDE_SHA = "b".repeat(40)

const document = (network: "testnet" | "mainnet") => ({
  profileId: network === "mainnet" ? "prod-v5" : "staging-v5",
  network,
  publishedAt: "2026-08-13T00:00:00Z",
  shared:
    network === "mainnet"
      ? { l1ChainId: 1, xmtpEnv: "production", rollupVersion: "1" }
      : { l1ChainId: 11155111, xmtpEnv: "dev", rollupVersion: "1821665230" },
  current: "0.4.0",
  versions: {
    "0.4.0": {
      schemaVersion: "1",
      gitSha: "a".repeat(40),
      deployedAt: "2026-08-19T08:11:59Z",
      nodeUrl: "https://node.example",
      l1RpcUrl: "https://l1.example",
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
      oxide: {
        manifestUrl: "https://manifest.invalid/v4.json",
        portal: PORTAL,
        ...(network === "mainnet" ? { expectedGitSha: OXIDE_SHA } : {}),
      },
      contracts: {
        claimFpc: {
          address: CLAIM_FPC,
          classId: CLAIM_FPC_CLASS,
          meta: { configHash: CONFIG_HASH, policyManifest: { version: 1, entries: [] } },
        },
        paylinkDirect: { classId: "0x" + "2c".repeat(32) },
      },
      vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) },
    },
  },
})

const profile = parseConfigProfile(document("testnet"))

const entry = {
  version: "v10",
  gitSha: OXIDE_SHA,
  timestamp: "2026-08-19T08:00:00Z",
  deployedAt: "2026-08-19T08:00:00Z",
  portal: PORTAL,
  chainId: "11155111",
  rollupVersion: "1821665230",
  token: "0x" + "05".repeat(20),
  l2Token: L2_TOKEN,
  l2SipaBroadcaster: L2_BROADCASTER,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "0x" + "06".repeat(48),
  registry: REGISTRY,
  namePortal: NAME_PORTAL,
  accountFactory: FACTORY,
  fpcBeneficiary: CLAIM_FPC,
}

const manifest = (...deployments: Record<string, unknown>[]) => ({
  schemaVersion: "4",
  deployments,
})

const manifestEntry = (gitSha = OXIDE_SHA) => ({
  label: "v10",
  gitSha,
  updatedAt: entry.timestamp,
  deployedAt: entry.deployedAt,
  portal: PORTAL,
  chainId: "1",
  rollupVersion: "1",
  pool: "0x" + "07".repeat(20),
  resolverGatewayUrl: "https://resolver.example",
  token: entry.token,
  l2Token: L2_TOKEN,
  l2SipaBroadcaster: L2_BROADCASTER,
  enclaveUrl: entry.enclaveUrl,
  pcr0: entry.pcr0,
  nameRegistry: REGISTRY,
  namePortal: NAME_PORTAL,
  accountFactory: FACTORY,
  fpcBeneficiary: CLAIM_FPC,
})

const compatible: DeploymentFacts = {
  entry,
  l1ChainId: 11155111,
  node: {
    l1ChainId: 11155111,
    rollupVersion: "1821665230",
    registry: AZTEC_REGISTRY,
    rollup: AZTEC_ROLLUP,
  },
  pinnedAztec: { registry: AZTEC_REGISTRY, rollup: AZTEC_ROLLUP },
  bundledClasses: { claimFpc: CLAIM_FPC_CLASS, token: TOKEN_CLASS, broadcaster: BROADCASTER_CLASS },
  instanceClasses: {
    l2Token: TOKEN_CLASS,
    l2SipaBroadcaster: BROADCASTER_CLASS,
    claimFpc: CLAIM_FPC_CLASS,
  },
  claimFpc: { feeJuice: 1n, configured: true, configHash: CONFIG_HASH },
  intended: { configHash: CONFIG_HASH, domainOwnerPubKey: OWNER_KEY },
  accountService: {
    healthy: true,
    registry: REGISTRY,
    chainId: "11155111",
    domainOwnerPubKey: OWNER_KEY,
  },
}

const runtime = (patch: Partial<DeploymentFacts>) => () =>
  assertCompatible(profile, { ...compatible, ...patch }, "runtime")
const service = (patch: Partial<NonNullable<DeploymentFacts["accountService"]>>) =>
  runtime({ accountService: { ...compatible.accountService!, ...patch } })

const EXCLUSIONS = {
  documentIsAuthority: "The composed document is the authority for the fact.",
  desiredGraph: "The fact came from the desired graph that the standard path does not have.",
  generationHost: "The fact exists only on a #1831 generation host.",
  coveredElsewhere: "Another check in this gate, or its own suite, covers the predicate.",
} as const

type Exclusion = keyof typeof EXCLUSIONS

type Predicate = { predicate: string } & ({ refuses: () => unknown } | { excluded: Exclusion })

const oldGateRefusals: Record<string, Predicate[]> = {
  "The profile does not select the desired Oxide deployment": [
    {
      predicate: "current !== versionId",
      excluded: "coveredElsewhere",
    },
    {
      predicate: "accountServiceUrl !== desired",
      excluded: "documentIsAuthority",
    },
    {
      predicate: "nodeUrl !== desired",
      excluded: "documentIsAuthority",
    },
    {
      predicate: "portal !== desired",
      refuses: () =>
        selectPinnedDeployment(profile, manifest({ ...manifestEntry(), portal: OTHER_L1 })),
    },
  ],
  "The profile ClaimFPC differs from the desired beneficiary": [
    {
      predicate: "pin.address !== fpcBeneficiary",
      refuses: runtime({ entry: { ...entry, fpcBeneficiary: OTHER } }),
    },
    {
      predicate: "pin.classId !== instance class",
      refuses: runtime({ instanceClasses: { ...compatible.instanceClasses, claimFpc: OTHER } }),
    },
  ],
  "The frontend artifact differs from the desired ClaimFPC class": [
    {
      predicate: "bundled ClaimFPC class !== pin.classId",
      refuses: runtime({ bundledClasses: { ...compatible.bundledClasses, claimFpc: OTHER } }),
    },
  ],
  "The frontend L1 RPC selects another chain": [
    {
      predicate: "profile l1RpcUrl chain !== shared.l1ChainId",
      refuses: runtime({ l1ChainId: 1 }),
    },
  ],
  "The profile and RPC chains differ": [
    {
      predicate: "profile l1RpcUrl chain !== shared.l1ChainId",
      refuses: runtime({ l1ChainId: 1 }),
    },
  ],
  "The frontend L2 artifacts differ from the desired Oxide classes": [
    {
      predicate: "bundled token class !== l2Token class",
      refuses: runtime({ bundledClasses: { ...compatible.bundledClasses, token: OTHER } }),
    },
    {
      predicate: "bundled broadcaster class !== l2SipaBroadcaster class",
      refuses: runtime({
        instanceClasses: { ...compatible.instanceClasses, l2SipaBroadcaster: OTHER },
      }),
    },
  ],
  "The profile ClaimFPC configuration does not support the desired deployment": [
    {
      predicate: "intended config hash !== pin.meta.configHash",
      refuses: runtime({ intended: { ...compatible.intended, configHash: OTHER } }),
    },
  ],
  "The profile and Aztec node networks differ": [
    {
      predicate: "node.l1ChainId !== shared.l1ChainId",
      refuses: runtime({ node: { ...compatible.node, l1ChainId: 1 } }),
    },
    {
      predicate: "node.rollupVersion !== shared.rollupVersion",
      refuses: runtime({ node: { ...compatible.node, rollupVersion: "1" } }),
    },
    {
      predicate: "node registryAddress !== desired",
      refuses: runtime({ node: { ...compatible.node, registry: OTHER_L1 } }),
    },
    {
      predicate: "node rollupAddress !== desired",
      refuses: runtime({ node: { ...compatible.node, rollup: OTHER_L1 } }),
    },
  ],
  "The account service identity is unavailable": [
    {
      predicate: "/domain/info not ok",
      refuses: service({ registry: undefined, chainId: undefined, domainOwnerPubKey: undefined }),
    },
  ],
  "The account service differs from the desired registration authority": [
    {
      predicate: "domainOwner !== registrationOwner",
      excluded: "coveredElsewhere",
    },
    {
      predicate: "domainOwnerPubKey !== desired key",
      refuses: service({ domainOwnerPubKey: "0x04" + "0e".repeat(64) }),
    },
    { predicate: "registry !== tuple.registry", refuses: service({ registry: OTHER_L1 }) },
    { predicate: "chainId !== L1 chain", refuses: service({ chainId: "1" }) },
  ],
  "The generation account API is unavailable": [
    { predicate: "/health not ok", refuses: service({ healthy: false }) },
  ],
  "The generation account API differs from its reviewed deployment identity": [
    {
      predicate: "testMode !== true",
      excluded: "generationHost",
    },
    {
      predicate: "deployment absent",
      excluded: "generationHost",
    },
    {
      predicate: "deployment.profileId/versionId/profileSha256/schema",
      excluded: "generationHost",
    },
    { predicate: "deployment.chainId", refuses: service({ chainId: "1" }) },
    { predicate: "deployment.registry", refuses: service({ registry: OTHER_L1 }) },
    {
      predicate: "deployment.registrationController",
      excluded: "generationHost",
    },
    {
      predicate: "deployment.accountFactory",
      excluded: "generationHost",
    },
  ],
  "The ClaimFPC instance is absent or has another class": [
    {
      predicate: "instance absent",
      refuses: runtime({ instanceClasses: { ...compatible.instanceClasses, claimFpc: undefined } }),
    },
    {
      predicate: "instance class !== pin.classId",
      refuses: runtime({ instanceClasses: { ...compatible.instanceClasses, claimFpc: OTHER } }),
    },
  ],
  "The existing ClaimFPC needs fee juice before deployment": [
    {
      predicate: "fee juice == 0",
      refuses: runtime({ claimFpc: { ...compatible.claimFpc, feeJuice: 0n } }),
    },
  ],
  "ClaimFPC must be configured before deploying Oxide": [
    {
      predicate: "!is_configured",
      refuses: runtime({ claimFpc: { ...compatible.claimFpc, configured: false } }),
    },
  ],
  "assertClaimFpcConfigMatches": [
    {
      predicate: "on-chain config !== intended config",
      refuses: runtime({ claimFpc: { ...compatible.claimFpc, configHash: OTHER } }),
    },
  ],
  "validateFactoryOnChain": [
    {
      predicate: "factory chain, code or derivation",
      excluded: "coveredElsewhere",
    },
  ],
  "assertDesiredFrontendInput": [
    {
      predicate: "desired input shape",
      excluded: "desiredGraph",
    },
  ],
}

describe("profile compatibility gate", () => {
  it("passes a document whose facts all match the deployment it pins, in both modes", () => {
    expect(() => assertCompatible(profile, compatible, "runtime")).not.toThrow()
    expect(() =>
      assertCompatible(profile, { ...compatible, accountService: undefined }, "prepare"),
    ).not.toThrow()
    expect(selectPinnedDeployment(profile, manifest(manifestEntry())).portal).toBe(PORTAL)
  })

  it("refuses every predicate the old gate refused, except the 11 whose fact the standard path has no source for", () => {
    const excluded: string[] = []
    for (const [refusal, predicates] of Object.entries(oldGateRefusals)) {
      for (const row of predicates) {
        const label = `${refusal}: ${row.predicate}`
        if ("refuses" in row) expect(row.refuses, label).toThrow()
        else {
          expect(Object.keys(EXCLUSIONS), label).toContain(row.excluded)
          excluded.push(label)
        }
      }
    }
    expect(excluded).toHaveLength(11)
  })

  it("covers every refusal of desiredPreflight.ts", () => {
    const source = readFileSync(new URL("../src/desiredPreflight.ts", import.meta.url), "utf8")
    const messages = [...source.matchAll(/throw new Error\("([^"]+)"\)/g)].map((m) => m[1])
    expect(messages).toHaveLength(15)
    for (const message of messages) expect(oldGateRefusals, message).toHaveProperty(message)
    for (const call of [
      "assertClaimFpcConfigMatches(",
      "validateFactoryOnChain(",
      "assertDesiredFrontendInput(",
    ])
      expect(source).toContain(call)
  })

  it("refuses a pinned entry on another network, and on mainnet another Oxide commit", () => {
    expect(runtime({ entry: { ...entry, chainId: "1" } })).toThrow()
    expect(runtime({ entry: { ...entry, rollupVersion: "1" } })).toThrow()
    expect(runtime({ node: { ...compatible.node, registry: OTHER_L1 } })).toThrow(/rollup/)
    const production = parseConfigProfile(document("mainnet"))
    expect(() => selectPinnedDeployment(production, manifest(manifestEntry()))).not.toThrow()
    expect(() =>
      selectPinnedDeployment(production, manifest(manifestEntry("c".repeat(40)))),
    ).toThrow(/sha/i)
  })

  it("runs the account-service checks only at runtime", () => {
    expect(() =>
      assertCompatible(profile, { ...compatible, accountService: undefined }, "runtime"),
    ).toThrow(/account service/)
    expect(() =>
      assertCompatible(profile, { ...compatible, accountService: undefined }, "prepare"),
    ).not.toThrow()
  })
})

describe("the gate's account-service and log seams", () => {
  it("offers the account service as a key source at runtime only", () => {
    expect(domainOwnerKeySource("runtime", "https://account.example/")).toEqual({
      accountServiceUrl: "https://account.example/",
    })
    expect(domainOwnerKeySource("prepare", "https://account.example/")).toEqual({})
  })

  it("keeps a URL's credentials, query and path out of a failure message", () => {
    expect(
      withoutUrlCredentials(
        'HTTP request failed: https://user:pw@eth.example/v2/SECRET?key=SECRET and "https://m.example/a/b.json"',
      ),
    ).toBe('HTTP request failed: https://eth.example and "https://m.example"')
  })

  it("keeps a path credential that carries a quote out of a failure message", () => {
    expect(withoutUrlCredentials("HTTP failed: https://rpc.example/v2/key'SECRET.")).toBe(
      "HTTP failed: https://rpc.example.",
    )
  })
})
