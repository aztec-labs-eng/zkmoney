/** What the sandbox profile generator's tests build from: a deploy envelope, the manifest it pins and the endpoints. */
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import { type ConfigProfile, type ConfigVersion, isSupportedVersion } from "@obsidion/config-client"
import {
  type SandboxEndpoints,
  SANDBOX_VERSION_ID,
  buildSandboxProfile,
} from "../src/generateSandboxProfile.ts"

export function liveVersion(profile: ConfigProfile): ConfigVersion {
  const entry = profile.versions[SANDBOX_VERSION_ID]
  if (!entry || !isSupportedVersion(entry)) throw new Error("expected a supported sandbox version")
  return entry
}

export const L2 = (nibble: string) => `0x${nibble.repeat(64)}`
export const SPONSOR_FPC = L2("1")
export const OIDC_KEY_REGISTRY = L2("3")
export const CLAIM_FPC = L2("4")
export const PASSWORD_FPC = L2("5")
export const L2_TOKEN = L2("6")
export const ADMIN_ACCOUNT = L2("a")
export const ACCOUNT_FACTORY = "0x1111111111111111111111111111111111111111"
export const GIT_SHA = "e".repeat(40)
export const PORTAL = "0x4444444444444444444444444444444444444444"

export const POLICY_MANIFEST = {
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

export const classIdOf = (name: string) => {
  const seed = [...name].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 0xffff, 7)
  return `0x${seed.toString(16).padStart(4, "0").repeat(16)}`
}

export function envelopeDoc(): any {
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
  }
}

export function manifestDoc(): any {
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

export const ENDPOINTS: SandboxEndpoints = {
  nodeUrl: "http://localhost:8080",
  l1RpcUrl: "http://localhost:8545",
  accountServiceUrl: "http://localhost:5060",
  zkmoneyApiUrl: "http://localhost:5090",
  paylinkDomain: "http://localhost:5173",
  oxideManifestUrl: "http://localhost:8083/oxide/sandbox.json",
}

export function build(overrides: Partial<Parameters<typeof buildSandboxProfile>[0]> = {}) {
  return buildSandboxProfile({
    envelope: envelopeDoc(),
    manifest: manifestDoc(),
    endpoints: ENDPOINTS,
    now: () => new Date("2026-08-12T09:00:00.000Z"),
    warn: () => {},
    ...overrides,
  })
}
