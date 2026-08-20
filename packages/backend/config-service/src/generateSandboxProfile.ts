import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { z } from "zod"
import { CONTRACT_SERVICE_VERSION, Network, SERVICE_PORTS } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  type ConfigContractEntry,
  type ConfigProfile,
  NETWORK_L1_CHAIN_IDS,
  formatProfileIssues,
  parseConfigProfile,
} from "@obsidion/config-service"
import { parseManifestEnvelope } from "./manifestSliceSchema.js"

/**
 * The sandbox profile: a schema-valid document built from what the local stack just deployed —
 * the deploy's manifest-slice envelope plus the generated oxide manifest — so profile-mode boot is
 * exercisable against a local chain. The envelope persists across warm relaunches (the launcher
 * regenerates the profile on every run but deploys only when its gate fires), so the generator
 * reads the prior run's envelope when the chain is already live.
 *
 * The document is ephemeral and expires 24h after generation, and `fetchConfigProfile` hard-fails
 * an expired document. A sandbox left up past that stops booting wallets with an EXPIRED error
 * until `sandbox-up.sh` runs again, which regenerates on every run.
 */

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const BACKEND_DIR = resolve(PACKAGE_ROOT, "..")

export const DEFAULT_ENVELOPE_PATH = join(BACKEND_DIR, ".deploy-state/sandbox/manifest-slice.json")
export const DEFAULT_MANIFEST_PATH = join(PACKAGE_ROOT, "generated/oxide/sandbox.json")
export const DEFAULT_ACCOUNT_SERVICE_ENV = join(BACKEND_DIR, "account-service/.env.sandbox")
export const DEFAULT_OUTPUT_DIR = join(PACKAGE_ROOT, "generated")

export const SANDBOX_PROFILE_ID = "sandbox"
/** A regenerated sandbox always starts over, so its one deployment is always the first. */
export const SANDBOX_VERSION_ID = "0.0.1"
const LIFESPAN_MS = 24 * 60 * 60 * 1000

/**
 * Every contract the sandbox profile carries. `instance` entries need a deployed address in the
 * envelope; the rest are pinned by class alone (paylinks are deployed per link and alphaAccount
 * per user). `boot` entries are dereferenced while a wallet boots — missing is fatal, not a
 * warning.
 */
const CONTRACTS: Record<string, { instance: boolean; boot: boolean }> = {
  sponsorFPC: { instance: true, boot: true },
  obsidionFPC: { instance: true, boot: true },
  oidcKeyRegistry: { instance: true, boot: true },
  claimFpc: { instance: true, boot: true },
  passwordFPC: { instance: true, boot: false },
  paylinkDirect: { instance: false, boot: true },
  paylinkEmail: { instance: false, boot: true },
  alphaAccount: { instance: false, boot: true },
}

/** Envelope entries the profile deliberately never carries. */
const SKIPPED_ENVELOPE_ENTRIES: ReadonlySet<string> = new Set([
  // Deploy-time operator account. The wallet has no ContractName for it, so an entry would be
  // dropped the moment the snapshot is built.
  "adminAccount",
  // Handled separately below — the one L1 entry, schema-shaped differently.
  "accountFactory",
])

export interface SandboxEndpoints {
  nodeUrl: string
  l1RpcUrl: string
  accountServiceUrl: string
  zkmoneyApiUrl: string
  paylinkDomain: string
  oxideManifestUrl: string
}

export interface SandboxProfileInputs {
  /** Parsed deployment manifest envelope (the deploy's MANIFEST_SLICE_PATH output). */
  envelope: unknown
  /** Parsed sandbox oxide manifest. */
  manifest: unknown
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

/** claimFpc's config is load-bearing (sponsorship dies without it) — never half-populated. */
function requireClaimFpcMeta(meta: unknown): Record<string, unknown> {
  if (
    !isRecord(meta) ||
    typeof meta.configHash !== "string" ||
    meta.policyManifest === undefined
  ) {
    throw new Error(
      "envelope claimFpc entry carries no configHash/policyManifest meta — the deploy that " +
        "wrote this envelope did not bind a ClaimFPC config; re-run the deploy",
    )
  }
  return meta
}

export async function buildSandboxProfile(input: SandboxProfileInputs): Promise<ConfigProfile> {
  const warn = input.warn ?? ((message: string) => console.warn(message))
  const envelope = parseManifestEnvelope(input.envelope)
  if (envelope.network !== Network.SANDBOX) {
    throw new Error(`envelope is for network "${envelope.network}" — the generator is sandbox-only`)
  }
  // The slot mirrors what every ContractService stamps locally; a foreign slot means the envelope
  // came from a deploy this checkout's clients cannot read.
  if (envelope.slot !== CONTRACT_SERVICE_VERSION) {
    throw new Error(
      `envelope slot "${envelope.slot}" is not this checkout's CONTRACT_SERVICE_VERSION ` +
        `("${CONTRACT_SERVICE_VERSION}") — re-run the deploy from this tree`,
    )
  }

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
  if (expectedEntryTimestamp !== envelope.oxide.timestamp) {
    warn(
      `sandbox profile: the oxide manifest was published ${expectedEntryTimestamp}, after the ` +
        `deploy read ${envelope.oxide.timestamp} — the served pair may describe two stacks; ` +
        `re-run the deploy if the oxide stack moved`,
    )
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

  const contracts: Record<string, ConfigContractEntry> = {}
  for (const [name, spec] of Object.entries(CONTRACTS)) {
    const entry = envelope.contracts[name]
    if (!entry) {
      if (spec.boot) {
        throw new Error(
          `envelope carries no "${name}", which the wallet dereferences at boot — re-run the deploy`,
        )
      }
      warn(`sandbox profile: omitting "${name}" — not in the deploy envelope`)
      continue
    }
    if (!("classId" in entry)) {
      throw new Error(`envelope entry "${name}" carries no classId`)
    }
    if (!spec.instance) {
      contracts[name] = { classId: entry.classId }
      continue
    }
    if (!("address" in entry)) {
      throw new Error(`envelope entry "${name}" carries no deployed address`)
    }
    const meta =
      name === "claimFpc"
        ? requireClaimFpcMeta((entry as { meta?: unknown }).meta)
        : (entry as { meta?: unknown }).meta
    contracts[name] = {
      address: entry.address,
      classId: entry.classId,
      ...(isRecord(meta) ? { meta } : {}),
    }
  }

  for (const key of Object.keys(envelope.contracts)) {
    if (SKIPPED_ENVELOPE_ENTRIES.has(key) || key in CONTRACTS) continue
    warn(`sandbox profile: envelope contract "${key}" has no profile entry`)
  }

  // The factory is a version contract like any other; the schema requires it L1-shaped, non-zero.
  const factory = envelope.contracts.accountFactory
  if (!factory || "classId" in factory) {
    throw new Error("envelope carries no L1 accountFactory entry")
  }
  contracts.accountFactory = { address: factory.address }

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
        // The commit of the deploy that produced these addresses — on a warm relaunch that is the
        // prior run's envelope, and the provenance says so rather than borrowing HEAD.
        gitSha: envelope.gitSha,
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
        vkeys: envelope.vkeys,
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
  envelopePath: string
  manifestPath: string
  outDir: string
} {
  let envelopePath = DEFAULT_ENVELOPE_PATH
  let manifestPath = DEFAULT_MANIFEST_PATH
  let outDir = DEFAULT_OUTPUT_DIR
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--envelope") envelopePath = argv[++i]
    else if (arg === "--manifest") manifestPath = argv[++i]
    else if (arg === "--out-dir") outDir = argv[++i]
    else throw new Error(`unknown argument: ${arg}`)
  }
  return { envelopePath, manifestPath, outDir }
}

async function main() {
  const { envelopePath, manifestPath, outDir } = parseArgs(process.argv.slice(2))
  const profile = await buildSandboxProfile({
    envelope: readJson(envelopePath, "deployment manifest envelope"),
    manifest: readJson(manifestPath, "sandbox oxide manifest"),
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
