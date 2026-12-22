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

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const BACKEND_DIR = resolve(PACKAGE_ROOT, "..")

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
export const SANDBOX_HOLDING_COPY_PATH = join(PACKAGE_ROOT, "sandbox-holding-copy.json")
export const SANDBOX_INVEST_PATH = join(PACKAGE_ROOT, "sandbox-invest.json")

export interface SandboxInvestAsset {
  bridge: string
  price: ConfigInvestPortal["price"]
  market?: ConfigInvestPortal["market"]
  words: AssetWords
}

export const SANDBOX_PROFILE_ID = "sandbox"
export const SANDBOX_VERSION_ID = "0.0.1"
const LIFESPAN_MS = 24 * 60 * 60 * 1000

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

const SKIPPED_ENVELOPE_ENTRIES: ReadonlySet<string> = new Set(["adminAccount"])

export interface SandboxEndpoints {
  nodeUrl: string
  l1RpcUrl: string
  accountServiceUrl: string
  zkmoneyApiUrl: string
  paylinkDomain: string
  oxideManifestUrl: string
}

export interface SandboxProfileInputs {
  envelope: unknown
  manifest: unknown
  endpoints: SandboxEndpoints
  readSymbol?: (token: string) => Promise<string>
  holdingCopy?: Readonly<Record<string, HoldingWords>>
  invest?: Readonly<Record<string, SandboxInvestAsset>>
  retired?: ConfigProfile
  retiredProfileUrl?: string
  expires?: boolean
  now?: () => Date
  warn?: (message: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const SANDBOX_ACCOUNT_SERVICE_PORT = 5060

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

  const { holdings, rejected } = deploymentHoldings(deployment)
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
    const bridgeId = `brg-${asset.bridge}-${deployment.label}`
    const bridge = others.find((other) => other.id === bridgeId)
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
  const portals: ConfigVersion["portals"] =
    invest.length > 0
      ? {
          main: [portal],
          savings: holdings.map(({ id, held, base, conversion }) => ({
            id,
            portal: held.portal,
            base: base.portal,
            conversion,
          })),
          invest: invest.map(({ id, portal, price, market }) => ({
            id,
            portal,
            price,
            ...(market ? { market } : {}),
          })),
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
      xmtpEnv: "dev",
      rollupVersion: tuple.rollupVersion,
      previousGenerationProfile,
    },
    current: versionId,
    versions: {
      [versionId]: {
        schemaVersion: "1",
        gitSha: envelope.gitSha,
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
        ...(portals
          ? {
              portals,
              invest: listed.invest,
              investCopy: Object.fromEntries(invest.map(({ id, words }) => [id, words])),
            }
          : {}),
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

function nextVersionId(ids: string[]): string {
  const [major, minor, patch] = ids
    .map((id) => id.split(".").map(Number))
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!)
    .at(-1)!
  return `${major}.${minor}.${patch! + 1}`
}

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
    if (arg === "--") continue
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
