import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { parseConfigProfile } from "@obsidion/config-client"
import {
  assertCompatible,
  selectPinnedDeployment,
  type DeploymentFacts,
} from "../src/profileCompatibility.js"

const PORTAL = "0x" + "01".repeat(20)
const FACTORY = "0x" + "02".repeat(20)
const REGISTRY = "0x" + "03".repeat(20)
const NAME_PORTAL = "0x" + "04".repeat(20)
const OTHER_L1 = "0x" + "09".repeat(20)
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
  node: { l1ChainId: 11155111, rollupVersion: "1821665230" },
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

type Predicate = { predicate: string } & ({ refuses: () => unknown } | { excluded: string })

const oldGateRefusals: Record<string, Predicate[]> = {
  "The profile does not select the desired Oxide deployment": [
    {
      predicate: "current !== versionId",
      excluded:
        "The composed document is the version; finalize refuses a document that is not its own current (publish-manifest.sh finalize).",
    },
    {
      predicate: "accountServiceUrl !== desired",
      excluded:
        "The document is the authority for its own service URL; the standard path has no desired graph.",
    },
    {
      predicate: "nodeUrl !== desired",
      excluded:
        "The document is the authority for its own node URL; the standard path has no desired graph.",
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
      refuses: runtime({ node: { l1ChainId: 1, rollupVersion: "1821665230" } }),
    },
    {
      predicate: "node.rollupVersion !== shared.rollupVersion",
      refuses: runtime({ node: { l1ChainId: 11155111, rollupVersion: "1" } }),
    },
    {
      predicate: "node registryAddress !== desired",
      excluded:
        "No standard-path authority carries the Aztec registry address; the rollup version and the pinned ClaimFPC instance on the node bind the node (accepted risk, decisions.local.md).",
    },
    {
      predicate: "node rollupAddress !== desired",
      excluded:
        "No standard-path authority carries the Aztec rollup address; the rollup version and the pinned ClaimFPC instance on the node bind the node (accepted risk, decisions.local.md).",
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
      excluded:
        "The owner address is derived from the owner key; the key comparison below covers it.",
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
      excluded:
        "#1831 generation hosts run in test mode; a production account service must not (credential.ts gating).",
    },
    {
      predicate: "deployment absent",
      excluded: "/health carries a deployment block only on #1831 generation hosts.",
    },
    {
      predicate: "deployment.profileId/versionId/profileSha256/schema",
      excluded: "#1831 generation identity; the standard path has no generation hosts.",
    },
    { predicate: "deployment.chainId", refuses: service({ chainId: "1" }) },
    { predicate: "deployment.registry", refuses: service({ registry: OTHER_L1 }) },
    {
      predicate: "deployment.registrationController",
      excluded:
        "/health carries the controller only on #1831 generation hosts; the ClaimFPC configuration hash binds the pinned deployment's controller surface.",
    },
    {
      predicate: "deployment.accountFactory",
      excluded:
        "/health carries the factory only on #1831 generation hosts; validateFactoryOnChain and the ClaimFPC configuration hash bind the pinned factory.",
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
      excluded:
        "The gate calls validateFactoryOnChain itself; its refusals are tested in accountFactoryValidation.test.ts.",
    },
  ],
  "assertDesiredFrontendInput": [
    {
      predicate: "desired input shape",
      excluded:
        "The desired input does not exist in the standard path; the profile schema and resolveWalletProfileDocument validate the document.",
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

  it("refuses every predicate the old gate refused, or names why the predicate has no standard-path source", () => {
    for (const [refusal, predicates] of Object.entries(oldGateRefusals)) {
      for (const row of predicates) {
        const label = `${refusal}: ${row.predicate}`
        if ("refuses" in row) expect(row.refuses, label).toThrow()
        else
          expect(row.excluded, label).toMatch(
            /#1831|desired graph|no standard-path authority|derived from|does not exist|tested in|finalize/i,
          )
      }
    }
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
