import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname, join, relative, resolve } from "path"
import { fileURLToPath } from "url"
import { z } from "zod"
import {
  CONTRACT_SERVICE_VERSION,
  Network,
  SERVICE_PORTS,
  WALLET_TOKEN_SYMBOL,
} from "@obsidion/core/constants"
import {
  type ConversionKind,
  deploymentHoldings,
  feeTokenBridge,
  oxideManifestGroups,
  pinnedOxideDeployment,
  profileHoldingsProblems,
} from "@obsidion/core/oxide"
import {
  type AssetWords,
  type ConfigContractEntry,
  type ConfigInvestPortal,
  type ConfigProfile,
  type ConfigVersion,
  type HoldingWords,
  NETWORK_L1_CHAIN_IDS,
  formatProfileIssues,
  parseConfigProfile,
} from "@obsidion/config-client"
import { createPublicClient, erc20Abi, http, type Address } from "viem"
import { parseManifestEnvelope } from "./manifestSliceSchema.js"

/**
 * A schema-valid sandbox document built from the deploy's manifest-slice envelope + the generated
 * oxide manifest; on a warm relaunch the generator reads the prior run's envelope. Expires 24h
 * after generation (`fetchConfigProfile` hard-fails expired); `sandbox-up.sh` regenerates.
 */

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const BACKEND_DIR = resolve(PACKAGE_ROOT, "..")

/** In the checkout, or at the same place under SANDBOX_STATE_ROOT (sandbox-env's sandboxPaths.ts) when it is set. */
const generatedPath = (path: string) =>
  process.env.SANDBOX_STATE_ROOT
    ? resolve(process.env.SANDBOX_STATE_ROOT, relative(resolve(BACKEND_DIR, "../.."), path))
    : path
export const DEFAULT_MANIFEST_PATH = generatedPath(
  join(PACKAGE_ROOT, "generated/oxide/sandbox.json"),
)
export const DEFAULT_ACCOUNT_SERVICE_ENV = generatedPath(
  join(BACKEND_DIR, "account-service/.env.sandbox"),
)
export const DEFAULT_OUTPUT_DIR = generatedPath(join(PACKAGE_ROOT, "generated"))
/** What the sandbox calls each holding, by its feature id without the deployment's label. */
export const SANDBOX_HOLDING_COPY_PATH = join(PACKAGE_ROOT, "sandbox-holding-copy.json")
/** The sandbox's investing assets, by the id the profile lists each under. */
export const SANDBOX_INVEST_PATH = join(PACKAGE_ROOT, "sandbox-invest.json")

/** An investing asset the sandbox lists where its deployment has the asset's bridge. */
export interface SandboxInvestAsset {
  /** The row key of the bridge whose token the asset is held as. */
  bridge: string
  /** Where the wallet reads the asset's dollar price. A sandbox token names the mainnet token it stands for. */
  price: ConfigInvestPortal["price"]
  /** Where the wallet reads the asset's market figures, as the mainnet coin it stands for. */
  market?: ConfigInvestPortal["market"]
  words: AssetWords
}

/** A holding of the `bridge` row's token over Main's, which the profile names where the manifest has no feature for it. */
interface SandboxSavings {
  bridge: string
  conversion: ConversionKind
}

/** By holding id without the deployment's label. */
const SANDBOX_SAVINGS: Readonly<Record<string, SandboxSavings>> = {
  "fea-sky": { bridge: "susds", conversion: "DaiUsds" },
}

export const SANDBOX_PROFILE_ID = "sandbox"
/** A regenerated sandbox always starts over, so its one deployment is always the first. */
export const SANDBOX_VERSION_ID = "0.0.1"
const LIFESPAN_MS = 24 * 60 * 60 * 1000

/**
 * `instance` entries need a deployed address in the envelope; the rest are class-only. `boot`
 * entries are dereferenced during wallet boot — missing is fatal, not a warning.
 */
const CONTRACTS: Record<string, { instance: boolean; boot: boolean }> = {
  sponsorFPC: { instance: true, boot: false },
  oidcKeyRegistry: { instance: true, boot: true },
  claimFpc: { instance: true, boot: true },
  passwordFPC: { instance: true, boot: false },
  paylinkDirect: { instance: false, boot: true },
  paylinkEmail: { instance: false, boot: true },
  obsidionAccountAlpha: { instance: false, boot: true },
  linkLocator: { instance: false, boot: false },
  noticeboard: { instance: false, boot: false },
}

/** Envelope entries the profile deliberately never carries. */
const SKIPPED_ENVELOPE_ENTRIES: ReadonlySet<string> = new Set([
  // Deploy-time operator account — no wallet ContractName, so the snapshot would drop it anyway.
  "adminAccount",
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
  /** The ERC-20 symbol of an L1 token: the profile names each bridge's asset by its token's. */
  readSymbol?: (token: string) => Promise<string>
  /**
   * Each holding's words, by its feature id without the deployment's `-<label>`, so a rolled label
   * keeps them. Absent, the profile carries none; present, every listed holding needs an entry.
   */
  holdingCopy?: Readonly<Record<string, HoldingWords>>
  /** The investing assets, by id. The profile lists each whose bridge the pinned deployment has. */
  invest?: Readonly<Record<string, SandboxInvestAsset>>
  /** The profile a cutover retired. */
  retired?: ConfigProfile
  /** Immutable local snapshot of `retired`. */
  retiredProfileUrl?: string
  /** False omits `expiresAt`: a profile baked into a cached build must not expire with the clock. */
  expires?: boolean
  now?: () => Date
  warn?: (message: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// The sandbox launcher pins account-service to 5060 (+ PORT_OFFSET); SERVICE_PORTS.accountService
// is the bare service's default and the wallet proxy's, not what the sandbox stack listens on.
const SANDBOX_ACCOUNT_SERVICE_PORT = 5060

/**
 * The account-service port is read from its generated .env.sandbox (a PORT_OFFSET band rides
 * along); zkmoney-api is the 5090 sandbox-up.sh starts it on (5070 is resolver-service's here).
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
    accountServiceUrl: `http://localhost:${port ?? SANDBOX_ACCOUNT_SERVICE_PORT}`,
    zkmoneyApiUrl: "http://localhost:5090",
    paylinkDomain: "http://localhost:5173",
    oxideManifestUrl: `http://localhost:${SERVICE_PORTS.configService}/oxide/sandbox.json`,
  }
}

/** claimFpc's config is load-bearing (sponsorship dies without it) — never half-populated. */
function requireClaimFpcMeta(meta: unknown): Record<string, unknown> {
  if (!isRecord(meta) || typeof meta.configHash !== "string" || meta.policyManifest === undefined) {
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
  // A foreign slot means the envelope came from a deploy this checkout's clients cannot read.
  if (envelope.slot !== CONTRACT_SERVICE_VERSION) {
    throw new Error(
      `envelope slot "${envelope.slot}" is not this checkout's CONTRACT_SERVICE_VERSION ` +
        `("${CONTRACT_SERVICE_VERSION}") — re-run the deploy from this tree`,
    )
  }

  const portal = envelope.oxide.portal
  const { deployment, pinned: pinnedBridge } = pinnedOxideDeployment(input.manifest, { portal })
  const tuple = pinnedBridge.tuple
  const pinOf = (gitSha: string) =>
    /^[0-9a-f]{40}$/.test(gitSha) && !/^0{40}$/.test(gitSha) ? gitSha : undefined
  const expectedGitSha = pinOf(tuple.gitSha)
  const samePortal = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase()
  const newest = oxideManifestGroups(input.manifest).at(-1)
  if (!newest?.some((entry) => samePortal(entry.portal, portal))) {
    throw new Error(
      `sandbox profile: the deploy envelope describes ${portal} but the newest sandbox deployment is ` +
        `${String(
          newest?.[0]?.label,
        )} — the contract deploy after the roll did not complete; re-run the deploy`,
    )
  }
  // The envelope's portal is the fee token's bridge; the deployment's other bridges are the other assets.
  const feeBridge = feeTokenBridge(deployment)
  if (feeBridge && !samePortal(feeBridge.portal, portal)) {
    throw new Error(
      `sandbox profile: the deploy envelope describes ${portal}, not the fee-token bridge ` +
        `${feeBridge.portal} of deployment ${deployment.label} — re-run the deploy`,
    )
  }
  if (Date.parse(tuple.timestamp) !== Date.parse(envelope.oxide.timestamp)) {
    throw new Error(
      `sandbox profile: deployment ${portal} is published ${tuple.timestamp} but the deploy ` +
        `read ${envelope.oxide.timestamp} — a fresh sandbox reproduces the same portal address, ` +
        "so the served pair would describe two stacks; re-run the deploy",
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
  for (const feature of deployment.features ?? []) {
    for (const [name, address] of Object.entries(feature.contracts)) contracts[name] = { address }
  }
  const pinned = (entry: { portal: string; gitSha: string }) => {
    const sha = pinOf(entry.gitSha)
    return { portal: entry.portal, ...(sha ? { expectedGitSha: sha } : {}) }
  }
  const others = deployment.bridges.filter((bridge) => bridge !== pinnedBridge)
  if (others.length > 0 && !input.readSymbol) {
    throw new Error(
      "sandbox profile: the deployment has other bridges and no reader for their symbols",
    )
  }
  const assets = [
    { symbol: WALLET_TOKEN_SYMBOL, ...pinned({ portal, gitSha: tuple.gitSha }) },
    ...(await Promise.all(
      others.map(async (bridge) => ({
        symbol: await input.readSymbol!(bridge.underlying),
        ...pinned(bridge.tuple),
      })),
    )),
  ]

  const bridgeOf = (row: string) =>
    others.find((bridge) => bridge.id === `brg-${row}-${deployment.label}`)
  const named = Object.entries(SANDBOX_SAVINGS).flatMap(([id, { bridge, conversion }]) => {
    const held = bridgeOf(bridge)
    return held
      ? [{ id: `${id}-${deployment.label}`, portal: held.portal, base: portal, conversion }]
      : []
  })
  const { holdings, rejected } = deploymentHoldings(deployment, named)
  for (const { id, code, detail } of rejected) {
    warn(`sandbox profile: leaving out the holding ${id} (${code}: ${detail})`)
  }

  const unlabelled = (id: string) =>
    id.endsWith(`-${deployment.label}`) ? id.slice(0, -deployment.label.length - 1) : id
  const holdingCopy = input.holdingCopy
  const words =
    holdingCopy &&
    Object.fromEntries(
      holdings.map(({ id }) => {
        const entry = holdingCopy[unlabelled(id)]
        if (!entry)
          throw new Error(
            `sandbox profile: the holding ${id} has no words; add "${unlabelled(id)}" to ` +
              relative(process.cwd(), SANDBOX_HOLDING_COPY_PATH),
          )
        return [id, entry]
      }),
    )

  const invest = Object.entries(input.invest ?? {}).flatMap(([id, asset]) => {
    const bridge = bridgeOf(asset.bridge)
    return bridge
      ? [
          {
            id,
            portal: bridge.portal,
            price: asset.price,
            ...(asset.market ? { market: asset.market } : {}),
            words: asset.words,
          },
        ]
      : []
  })
  // Without `portals` the wallet takes every bridge that no feature binds as one of Main's.
  const portals: ConfigVersion["portals"] =
    others.length > 0
      ? {
          main: [portal],
          savings: holdings.map(({ id, held, base, conversion }) => ({
            id,
            portal: held.portal,
            base: base.portal,
            conversion,
          })),
          ...(invest.length > 0
            ? {
                invest: invest.map(({ id, portal, price, market }) => ({
                  id,
                  portal,
                  price,
                  ...(market ? { market } : {}),
                })),
              }
            : {}),
        }
      : undefined
  const listed = { holdings: holdings.map(({ id }) => id), invest: invest.map(({ id }) => id) }
  const problems = profileHoldingsProblems(deployment, { portals, ...listed })
  if (problems.length > 0) {
    throw new Error(
      `sandbox profile: deployment ${deployment.label} cannot carry it:\n${problems.join("\n")}`,
    )
  }

  const publishedAt = (input.now?.() ?? new Date()).getTime()
  if (input.retired && !input.retiredProfileUrl) {
    throw new Error("a retired sandbox profile requires its immutable profile URL")
  }
  const versionId = input.retired
    ? nextVersionId(Object.keys(input.retired.versions))
    : SANDBOX_VERSION_ID
  const previousGenerationProfile = input.retiredProfileUrl ?? null
  const document = {
    profileId: SANDBOX_PROFILE_ID,
    network: Network.SANDBOX,
    publishedAt: new Date(publishedAt).toISOString(),
    ...(input.expires === false
      ? {}
      : { expiresAt: new Date(publishedAt + LIFESPAN_MS).toISOString() }),
    shared: {
      l1ChainId: NETWORK_L1_CHAIN_IDS.sandbox,
      // "local" would point messaging at an address no launcher binds.
      xmtpEnv: "dev",
      rollupVersion: tuple.rollupVersion,
      previousGenerationProfile,
    },
    current: versionId,
    versions: {
      [versionId]: {
        schemaVersion: "1",
        // The deploy's own commit — never HEAD, which a warm relaunch would misattribute.
        gitSha: envelope.gitSha,
        // Generation time is deploy time here — the one case where the two genuinely coincide.
        deployedAt: new Date(publishedAt).toISOString(),
        nodeUrl: input.endpoints.nodeUrl,
        l1RpcUrl: input.endpoints.l1RpcUrl,
        accountServiceUrl: input.endpoints.accountServiceUrl,
        zkmoneyApiUrl: input.endpoints.zkmoneyApiUrl,
        paylinkDomain: input.endpoints.paylinkDomain,
        oxide: {
          manifestUrl: input.endpoints.oxideManifestUrl,
          portal,
          ...(expectedGitSha ? { expectedGitSha } : {}),
        },
        assets,
        ...(holdings.length > 0 ? { holdings: listed.holdings } : {}),
        ...(words && holdings.length > 0 ? { holdingCopy: words } : {}),
        ...(portals ? { portals } : {}),
        ...(invest.length > 0
          ? {
              invest: listed.invest,
              investCopy: Object.fromEntries(invest.map(({ id, words }) => [id, words])),
            }
          : {}),
        namePortalRecipient: envelope.contracts.claimFpc.meta.namePortalRecipient,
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

/** The patch after the highest of `ids`. */
function nextVersionId(ids: string[]): string {
  const [major, minor, patch] = ids
    .map((id) => id.split(".").map(Number))
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!)
    .at(-1)!
  return `${major}.${minor}.${patch! + 1}`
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
  retirePrevious: boolean
} {
  let envelopePath: string | undefined
  let manifestPath = DEFAULT_MANIFEST_PATH
  let outDir = DEFAULT_OUTPUT_DIR
  let retirePrevious = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--envelope") envelopePath = argv[++i]
    else if (arg === "--manifest") manifestPath = argv[++i]
    else if (arg === "--out-dir") outDir = argv[++i]
    else if (arg === "--retire-previous") retirePrevious = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!envelopePath) throw new Error("--envelope <path> is required: the sandbox deploy's envelope")
  return { envelopePath, manifestPath, outDir, retirePrevious }
}

async function main() {
  const { envelopePath, manifestPath, outDir, retirePrevious } = parseArgs(process.argv.slice(2))
  // The file layer requires `<profileId>.json`, so the name is never an operator's choice.
  const path = join(outDir, `${SANDBOX_PROFILE_ID}.json`)
  const endpoints = sandboxEndpoints()
  const l1 = createPublicClient({ transport: http(endpoints.l1RpcUrl) })
  const retired = retirePrevious ? parseConfigProfile(readJson(path, "sandbox profile")) : undefined
  const historyFile = retired
    ? `sandbox-history-${retired.current.replaceAll(".", "-")}.json`
    : undefined
  const historyPath = historyFile ? join(outDir, historyFile) : undefined
  const portOffset = Number(process.env.PORT_OFFSET || "0")
  const configServiceHost = process.env.OXIDE_SANDBOX_HOST_URL || "http://localhost"
  const retiredProfileUrl = retired
    ? `${configServiceHost}:${SERVICE_PORTS.configService + portOffset}/profiles/${historyFile}`
    : undefined
  if (retired && historyPath) writeProfileFile(historyPath, retired)
  const profile = await buildSandboxProfile({
    envelope: readJson(envelopePath, "deployment manifest envelope"),
    manifest: readJson(manifestPath, "sandbox oxide manifest"),
    endpoints,
    readSymbol: (token) =>
      l1.readContract({ address: token as Address, abi: erc20Abi, functionName: "symbol" }),
    holdingCopy: readJson(SANDBOX_HOLDING_COPY_PATH, "sandbox holding words") as Record<
      string,
      HoldingWords
    >,
    invest: readJson(SANDBOX_INVEST_PATH, "sandbox investing assets") as Record<
      string,
      SandboxInvestAsset
    >,
    ...(retired ? { retired, retiredProfileUrl } : {}),
  })
  writeProfileFile(path, profile)
  console.log(`wrote ${profile.profileId} profile → ${path} (expires ${profile.expiresAt})`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
