import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { z } from "zod"
import {
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  Network,
  SERVICE_PORTS,
  isNetworkScoped,
} from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  type ConfigContractEntry,
  type ConfigProfile,
  NETWORK_L1_CHAIN_IDS,
  formatProfileIssues,
  parseConfigProfile,
} from "@obsidion/config-service"

/**
 * The sandbox profile: a schema-valid document built from what the local stack just deployed —
 * the address registry's sandbox slot plus the generated oxide manifest — so profile-mode boot is
 * exercisable against a local chain.
 *
 * The document is ephemeral and expires 24h after generation, and `fetchConfigProfile` hard-fails
 * an expired document. A sandbox left up past that stops booting wallets with an EXPIRED error
 * until `sandbox-up.sh` runs again, which regenerates on every run.
 */

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const BACKEND_DIR = resolve(PACKAGE_ROOT, "..")
const REPO_ROOT = resolve(BACKEND_DIR, "../..")

export const DEFAULT_REGISTRY_PATH = join(BACKEND_DIR, "address-registry/deployed-contracts.json")
export const DEFAULT_MANIFEST_PATH = join(BACKEND_DIR, "address-registry/sandbox.json")
export const DEFAULT_ACCOUNT_SERVICE_ENV = join(BACKEND_DIR, "account-service/.env.sandbox")
export const DEFAULT_OUTPUT_DIR = join(PACKAGE_ROOT, "generated")
export const DEFAULT_ARTIFACT_DIR = join(REPO_ROOT, "packages/contracts/src/artifacts/target")

export const SANDBOX_PROFILE_ID = "sandbox"
/** A regenerated sandbox always starts over, so its one deployment is always the first. */
export const SANDBOX_VERSION_ID = "0.0.1"
const LIFESPAN_MS = 24 * 60 * 60 * 1000

interface ContractSpec {
  /**
   * Registry record supplying the deployed address. Absent for class-only contracts: paylinks are
   * deployed per link and alphaAccount per user, so neither has a single deployed instance.
   */
  registryKey?: string
  /** Compiled artifact, relative to the contracts target dir. */
  artifact: string
  /** Dereferenced while a wallet boots — a missing artifact here is fatal, not a warning. */
  boot: boolean
}

/**
 * Every contract the sandbox profile carries, and the artifact its class id comes from. Enumerated
 * rather than derived: the artifact file names do not follow from the registry keys, and a wrong
 * guess would serve a class id no app can match.
 */
const CONTRACTS: Record<string, ContractSpec> = {
  sponsorFPC: {
    registryKey: DEFAULT_CONTRACTS.sponsorFPC,
    artifact: "sponsor_fpc/sponsor_fpc-SponsorFPC.json",
    boot: true,
  },
  obsidionFPC: {
    registryKey: DEFAULT_CONTRACTS.obsidionFPC,
    artifact: "obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    boot: true,
  },
  oidcKeyRegistry: {
    registryKey: DEFAULT_CONTRACTS.oidcKeyRegistry,
    artifact: "oidc_key_registry/oidc_key_registry-OidcKeyRegistry.json",
    boot: true,
  },
  claimFpc: {
    registryKey: DEFAULT_CONTRACTS.claimFpc,
    artifact: "claim_fpc/claim_fpc-ClaimFPC.json",
    boot: true,
  },
  passwordFPC: {
    registryKey: DEFAULT_CONTRACTS.passwordFPC,
    artifact: "password_fpc/password_fpc-PasswordFPC.json",
    boot: false,
  },
  paylinkDirect: { artifact: "paylink_direct/paylink_direct-PaylinkDirect.json", boot: true },
  paylinkEmail: { artifact: "paylink_email/paylink_email-PaylinkEmail.json", boot: true },
  alphaAccount: {
    artifact: "alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json",
    boot: true,
  },
}

/** Registry keys the profile deliberately never carries. */
const SKIPPED_REGISTRY_KEYS: ReadonlySet<string> = new Set([
  // Not a contract: the per-network L1 block the oxide deploy patches in.
  "l1Addresses",
  // Deploy-time operator account. The wallet has no ContractName for it, so an entry would be
  // dropped the moment the snapshot is built.
  "adminAccount",
  // Oxide-owned: the manifest supplies its address at read time. deploySandboxOxide patches the
  // live l2Token into this record's sandbox slot, so copying the address through would put a
  // registry token in the snapshot and serve it whenever the manifest is down.
  DEFAULT_CONTRACTS.assertedToken,
])

/** The profile states the address itself; the artifact hashes are the deploy script's bookkeeping. */
const NON_META_RECORD_KEYS: ReadonlySet<string> = new Set([
  "address",
  "artifactHash",
  "artifactHashByNetwork",
])

/** Compiled artifact → contract class id. Injected so tests need no built artifacts. */
export type ClassIdResolver = (artifactPath: string) => Promise<string | undefined>

export interface SandboxEndpoints {
  nodeUrl: string
  l1RpcUrl: string
  accountServiceUrl: string
  zkmoneyApiUrl: string
  paylinkDomain: string
  oxideManifestUrl: string
}

export interface SandboxProfileInputs {
  /** Parsed `address-registry/deployed-contracts.json`. */
  registry: unknown
  /** Parsed sandbox oxide manifest. */
  manifest: unknown
  classIdFor: ClassIdResolver
  endpoints: SandboxEndpoints
  now?: () => Date
  warn?: (message: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Where every sandbox endpoint comes from: the node and L1 RPC mirror deploySandboxOxide's own
 * defaults, the account-service port is the one written into its generated .env.sandbox (so a
 * PORT_OFFSET band rides along), zkmoney-api is the 5090 sandbox-up.sh starts it on (5070 belongs
 * to resolver-service here), the paylink origin is the one PaylinkService composes links against,
 * and the oxide manifest is config-service's own `/oxide/sandbox.json` route (serve.ts reads it
 * from OXIDE_SANDBOX_MANIFEST_PATH).
 */
export function sandboxEndpoints(
  env: NodeJS.ProcessEnv = process.env,
  accountServiceEnvFile: string = DEFAULT_ACCOUNT_SERVICE_ENV,
): SandboxEndpoints {
  const port = existsSync(accountServiceEnvFile)
    ? /^PORT=(\d+)$/m.exec(readFileSync(accountServiceEnvFile, "utf8"))?.[1]
    : undefined
  return {
    nodeUrl: env.AZTEC_NODE_URL || "http://localhost:8080",
    l1RpcUrl: env.L1_RPC_URL || "http://localhost:8545",
    accountServiceUrl: `http://localhost:${port ?? SERVICE_PORTS.accountService}`,
    zkmoneyApiUrl: "http://localhost:5090",
    paylinkDomain: env.PAYLINK_DOMAIN || "https://paylink.zk.money",
    oxideManifestUrl: `http://localhost:${SERVICE_PORTS.configService}/oxide/sandbox.json`,
  }
}

/** The manifest's `versions` key — oxide's stack name, unrelated to the wallet version above it. */
function manifestStack(manifest: unknown): string {
  const versions =
    isRecord(manifest) && isRecord(manifest.versions) ? Object.keys(manifest.versions) : []
  if (versions.length !== 1) {
    throw new Error(
      `sandbox oxide manifest must carry exactly one versions entry (found ` +
        `${versions.length > 0 ? versions.join(", ") : "none"})`,
    )
  }
  return versions[0]
}

/** Omit, never empty-string: the registry seeds every network slot with `""`. */
function sandboxAddress(record: Record<string, unknown>): string | undefined {
  const address = isRecord(record.address) ? record.address[Network.SANDBOX] : undefined
  return typeof address === "string" && address.length > 0 ? address : undefined
}

/**
 * The record's per-contract config. Profile mode serves `meta` verbatim — nothing downstream
 * unwraps the network scoping the registry record carries (ClaimFPC's policyManifest is the one
 * that matters: sponsorship dies without it), so resolve it to this network here.
 */
function entryMeta(record: Record<string, unknown>): Record<string, unknown> | undefined {
  const meta: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (NON_META_RECORD_KEYS.has(key)) continue
    const resolved = isRecord(value) && isNetworkScoped(value) ? value[Network.SANDBOX] : value
    if (resolved !== undefined) meta[key] = resolved
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}

export async function buildSandboxProfile(input: SandboxProfileInputs): Promise<ConfigProfile> {
  const warn = input.warn ?? ((message: string) => console.warn(message))
  const stack = manifestStack(input.manifest)
  const { tuple } = extractOxideEnvTuple(input.manifest, stack)
  // The generator holds the manifest and the document in one run, so it records the entry's real
  // publish-stamp rather than the sentinel a hand-authored document has to carry.
  const manifestVersions = isRecord(input.manifest) ? input.manifest.versions : undefined
  const stackEntry = isRecord(manifestVersions) ? manifestVersions[stack] : undefined
  const currentEntry = isRecord(stackEntry) ? stackEntry.current : undefined
  if (!isRecord(currentEntry)) {
    throw new Error(`sandbox oxide manifest has no versions["${stack}"].current entry to pin`)
  }
  const expectedEntryTimestamp = currentEntry.timestamp
  if (typeof expectedEntryTimestamp !== "string" || Number.isNaN(Date.parse(expectedEntryTimestamp))) {
    throw new Error(
      `sandbox oxide manifest versions["${stack}"].current carries no parseable timestamp to pin ` +
        `(got ${JSON.stringify(expectedEntryTimestamp)})`,
    )
  }
  // The registry's own L1 block carries token/portal only; the factory is oxide's to publish.
  if (!tuple.accountFactory) {
    throw new Error(`sandbox oxide manifest has no shared.accountFactory (stack "${stack}")`)
  }
  // Informational in the tuple (absent becomes ""), load-bearing here: it names the rollup the
  // document is scoped to. Blame the manifest rather than letting the schema reject the document it
  // produced.
  if (!/^\d+$/.test(tuple.rollupVersion)) {
    throw new Error(
      `sandbox oxide manifest has no numeric rollupVersion (stack "${stack}", got ` +
        `${JSON.stringify(tuple.rollupVersion)})`,
    )
  }

  const registry = isRecord(input.registry) ? input.registry : {}
  const versionSlot = registry[CONTRACT_SERVICE_VERSION]
  const slot = isRecord(versionSlot) ? versionSlot : {}

  const contracts: Record<string, ConfigContractEntry> = {}
  for (const [name, spec] of Object.entries(CONTRACTS)) {
    const classId = await input.classIdFor(spec.artifact)
    if (!classId) {
      if (spec.boot) {
        throw new Error(
          `no compiled artifact at ${spec.artifact} for "${name}", which the wallet dereferences ` +
            `at boot — run \`pnpm build-contracts\``,
        )
      }
      warn(`sandbox profile: omitting "${name}" — no compiled artifact at ${spec.artifact}`)
      continue
    }
    if (!spec.registryKey) {
      contracts[name] = { classId }
      continue
    }
    const stored = slot[spec.registryKey]
    const record = isRecord(stored) ? stored : undefined
    const address = record && sandboxAddress(record)
    if (!record || !address) {
      warn(`sandbox profile: omitting "${name}" — no sandbox address in the registry`)
      continue
    }
    const meta = entryMeta(record)
    contracts[name] = { address, classId, ...(meta === undefined ? {} : { meta }) }
  }

  for (const key of Object.keys(slot)) {
    if (SKIPPED_REGISTRY_KEYS.has(key)) continue
    if (Object.values(CONTRACTS).some((spec) => spec.registryKey === key)) continue
    warn(`sandbox profile: registry contract "${key}" has no profile entry`)
  }

  // The factory is a version contract like any other; the schema requires it L1-shaped, non-zero.
  contracts.accountFactory = { address: tuple.accountFactory }

  const publishedAt = (input.now?.() ?? new Date()).getTime()
  const document = {
    profileId: SANDBOX_PROFILE_ID,
    network: Network.SANDBOX,
    publishedAt: new Date(publishedAt).toISOString(),
    expiresAt: new Date(publishedAt + LIFESPAN_MS).toISOString(),
    shared: {
      l1ChainId: NETWORK_L1_CHAIN_IDS.sandbox,
      // Nothing in the sandbox stack runs an XMTP node, and both wallets default every build to
      // "dev" — serving "local" would point messaging at an address no launcher binds.
      xmtpEnv: "dev",
      rollupVersion: tuple.rollupVersion,
    },
    current: SANDBOX_VERSION_ID,
    versions: {
      [SANDBOX_VERSION_ID]: {
        schemaVersion: "1",
        // Generation time is the deploy time here: the stack the document describes was brought up
        // moments ago, which is the one case where the two genuinely coincide.
        deployedAt: new Date(publishedAt).toISOString(),
        nodeUrl: input.endpoints.nodeUrl,
        l1RpcUrl: input.endpoints.l1RpcUrl,
        accountServiceUrl: input.endpoints.accountServiceUrl,
        zkmoneyApiUrl: input.endpoints.zkmoneyApiUrl,
        paylinkDomain: input.endpoints.paylinkDomain,
        oxide: { manifestUrl: input.endpoints.oxideManifestUrl, stack, expectedEntryTimestamp },
        contracts,
      },
    },
  }

  try {
    return parseConfigProfile(document)
  } catch (e) {
    if (e instanceof z.ZodError) {
      throw new Error(`generated sandbox profile is invalid:\n${formatProfileIssues(e)}`)
    }
    throw e
  }
}

/**
 * Class ids from the artifacts the apps bundle — the same compilation, so the paylink asserts
 * match by construction. An artifact that was never built resolves to undefined.
 */
export function artifactClassIdResolver(targetDir: string = DEFAULT_ARTIFACT_DIR): ClassIdResolver {
  return async (artifactPath) => {
    const file = join(targetDir, artifactPath)
    if (!existsSync(file)) return undefined
    const { loadContractArtifact } = await import("@aztec/stdlib/abi")
    const { getContractClassFromArtifact } = await import("@aztec/stdlib/contract")
    type ArtifactJson = Parameters<typeof loadContractArtifact>[0]
    const json = JSON.parse(readFileSync(file, "utf8")) as ArtifactJson
    return (await getContractClassFromArtifact(loadContractArtifact(json))).id.toString()
  }
}

/** serve.ts re-reads per request, so a partial write must never be servable. */
export function writeProfileFile(path: string, profile: ConfigProfile): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(profile, null, 2)}\n`)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

function readJson(path: string, label: string): unknown {
  if (!existsSync(path)) {
    throw new Error(`${label} not found at ${path} — bring the sandbox up first`)
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (e) {
    throw new Error(`${label} at ${path} is not valid JSON: ${(e as Error).message}`)
  }
}

function parseArgs(argv: string[]): {
  registryPath: string
  manifestPath: string
  outDir: string
  artifactDir: string
} {
  let registryPath = DEFAULT_REGISTRY_PATH
  let manifestPath = DEFAULT_MANIFEST_PATH
  let outDir = DEFAULT_OUTPUT_DIR
  let artifactDir = DEFAULT_ARTIFACT_DIR
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--registry") registryPath = argv[++i]
    else if (arg === "--manifest") manifestPath = argv[++i]
    else if (arg === "--out-dir") outDir = argv[++i]
    else if (arg === "--artifacts") artifactDir = argv[++i]
    else throw new Error(`unknown argument: ${arg}`)
  }
  return { registryPath, manifestPath, outDir, artifactDir }
}

async function main() {
  const { registryPath, manifestPath, outDir, artifactDir } = parseArgs(process.argv.slice(2))
  const profile = await buildSandboxProfile({
    registry: readJson(registryPath, "address registry"),
    manifest: readJson(manifestPath, "sandbox oxide manifest"),
    classIdFor: artifactClassIdResolver(artifactDir),
    endpoints: sandboxEndpoints(),
  })
  // The file layer requires `<profileId>.json`, so the name is never an operator's choice.
  const path = join(outDir, `${profile.profileId}.json`)
  writeProfileFile(path, profile)
  console.log(`wrote ${profile.profileId} profile → ${path} (expires ${profile.expiresAt})`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
