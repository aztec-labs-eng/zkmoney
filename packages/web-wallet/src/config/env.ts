import { selectWebPasskeyRpId } from "@obsidion/passkey-web"
import { Network, createClassArtifactResolver } from "@obsidion/sdk"
import {
  createArtifactCatalog,
  retiredRollupNodes,
  resolveWalletProfile,
  type ConfigProfileErrorCode,
  type WalletSourceRollup,
  type WalletSourceRollupIssue,
  type Features,
  type AssetWords,
  type ConfigInvestPortal,
  type ConfigVersion,
  type HoldingWords,
  type WalletProfileBoot,
} from "@obsidion/config-client"
import { DEMO_ROLLUP } from "../platform/storage/rollupStorage"
import { openWalletStore } from "../platform/storage/walletStorage"
import {
  endpointDigest,
  readEndpointOverrides,
  tryNormalizeEndpoint,
  type EndpointKind,
  type EndpointOverrides,
} from "./endpointOverrides"
import { getDesktopL1Bridge } from "../platform/desktopBridge"
import { CLAIM_FPC_FUNDING, l1ChainIdForNetwork, PASSKEY_RP_NAME } from "@obsidion/core/constants"
import type { SavingsPortal } from "@obsidion/core/oxide"
import type { ContractServiceOptions, OxideEnvProfile } from "@obsidion/core/types"
import { assertHostProfileUrl, assertProfilePolicy, parseNetwork } from "./profilePolicy"
import { loadWalletFeatures } from "./walletFeatures"
import { WalletError, type PredicateScreeningConfig } from "@obsidion/front-core"
import type { Chain } from "viem/chains"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"

export type EndpointSource = "settings" | "default"

export type ProfileAsset = NonNullable<ConfigVersion["assets"]>[number]
export type { HoldingWords }
export type HoldingCopy = Readonly<Record<string, HoldingWords>>
export type { AssetWords }
export type InvestCopy = Readonly<Record<string, AssetWords>>

export interface EndpointProvenance {
  source: EndpointSource
  isDefault: boolean
}

export type WebWalletConfig = {
  network: Network
  nodeUrl: string
  nodeApiKey?: string
  sourceRollupApiKey?: string
  endpoints: Record<EndpointKind, EndpointProvenance>
  nodeEndpointDigest?: string
  sourceNodeEndpointDigest?: string
  profileRollupVersion: string
  oxideProfile: OxideEnvProfile
  sourceRollupNodes?: ReadonlyMap<string, string>
  sourceRollups?: readonly WalletSourceRollup[]
  sourceRollupIssues?: readonly WalletSourceRollupIssue[]
  l1ChainId: number
  l1Chain: Chain
  swapChainId?: number
  rpId: string
  rpName: string
  l1RpcUrl: string
  swapRouteShowcase?: boolean
  ethereumMainnetRpcUrl?: string
  optimismRpcUrl?: string
  fpcRefuelThreshold: bigint
  claimFpcAddress?: string
  accountServiceUrl: string
  pricesUrl: string
  marketUrl: string
  accountServiceTestMode: boolean
  enclaveUrl: string
  proverEnabled: boolean
  xmtpEnv: "local" | "dev" | "production"
  predicate?: PredicateScreeningConfig
  assets: ProfileAsset[]
  features: Features
  holdings: readonly string[] | undefined
  portals:
    | {
        main: readonly string[]
        savings: readonly SavingsPortal[]
        invest?: readonly ConfigInvestPortal[]
      }
    | undefined
  holdingCopy: HoldingCopy
  invest: readonly string[] | undefined
  investCopy: InvestCopy
}

function resolveAccountServiceTestMode(
  env: Record<string, string | undefined>,
  network: Network,
): boolean {
  const raw = env.VITE_ACCOUNT_SERVICE_TEST_MODE
  const testMode = raw === undefined ? network === Network.SANDBOX : raw === "true"
  if (testMode && network === Network.MAINNET) {
    throw new WalletError(
      "config.invalid",
      "VITE_ACCOUNT_SERVICE_TEST_MODE=true bypasses the personhood gate — not valid on mainnet",
    )
  }
  return testMode
}

function defaultEnclaveUrl(env: Record<string, string | undefined>, network: Network): string {
  return env.VITE_ENCLAVE_URL ?? (network === Network.SANDBOX ? "/svc/enclave" : "")
}

function resolvePredicateConfig(
  env: Record<string, string | undefined>,
  network: Network,
): PredicateScreeningConfig | undefined {
  if (env.VITE_PREDICATE_DISABLED === "true") {
    if (network === Network.MAINNET) {
      throw new WalletError(
        "config.invalid",
        "VITE_PREDICATE_DISABLED=true turns off L1 address screening — not valid on mainnet",
      )
    }
    return undefined
  }
  const apiKey = env.VITE_PREDICATE_API_KEY
  const verificationHash = env.VITE_PREDICATE_VERIFICATION_HASH
  const chain = env.VITE_PREDICATE_CHAIN
  if (!verificationHash) {
    if (network === Network.MAINNET) {
      throw new WalletError(
        "config.invalid",
        "Mainnet requires L1 address screening — set VITE_PREDICATE_VERIFICATION_HASH and " +
          "VITE_PREDICATE_CHAIN (plus VITE_PREDICATE_API_KEY when no key-injecting proxy fronts the API)",
      )
    }
    if (apiKey) {
      throw new WalletError(
        "config.invalid",
        "Partial Predicate config — VITE_PREDICATE_API_KEY is set without " +
          "VITE_PREDICATE_VERIFICATION_HASH",
      )
    }
    return undefined
  }
  if (!chain) {
    throw new WalletError(
      "config.invalid",
      "Partial Predicate config — VITE_PREDICATE_VERIFICATION_HASH requires VITE_PREDICATE_CHAIN",
    )
  }
  return {
    apiKey: apiKey || undefined,
    verificationHash,
    chain,
    baseUrl: env.VITE_PREDICATE_BASE_URL || "/svc/predicate",
  }
}

export type RuntimeEndpoints = {
  configProfileUrl?: string
  bootFromBakedProfile?: boolean
}

function runtimeEndpoints(): RuntimeEndpoints {
  const raw = (globalThis as { __ZKMONEY_ENDPOINTS__?: unknown }).__ZKMONEY_ENDPOINTS__
  if (!raw || typeof raw !== "object") return {}
  const source = raw as Record<string, unknown>
  const picked: RuntimeEndpoints = {}
  if (typeof source.configProfileUrl === "string" && source.configProfileUrl.length > 0) {
    picked.configProfileUrl = source.configProfileUrl
  }
  if (source.bootFromBakedProfile === true) picked.bootFromBakedProfile = true
  return picked
}

function hostConfiguration(
  env: Record<string, string | undefined>,
  runtime: RuntimeEndpoints,
): RuntimeEndpoints {
  if (env.VITE_DESKTOP_BUILD !== "true" || !getDesktopL1Bridge()) return {}
  return runtime.bootFromBakedProfile ? { bootFromBakedProfile: true } : runtime
}

export function resolveNetwork(env: Record<string, string | undefined>): Network {
  return parseNetwork(env.VITE_NETWORK)
}

export type BaseWebWalletConfig = Omit<
  WebWalletConfig,
  | "oxideProfile"
  | "endpoints"
  | "nodeEndpointDigest"
  | "profileRollupVersion"
  | "assets"
  | "features"
  | "xmtpEnv"
  | "holdings"
  | "portals"
  | "holdingCopy"
  | "invest"
  | "investCopy"
>

export function loadConfig(
  env: Record<string, string | undefined> = import.meta.env,
): BaseWebWalletConfig {
  const network = resolveNetwork(env)
  const l1ChainId = l1ChainIdForNetwork(network)
  return {
    network,
    nodeUrl: env.VITE_NODE_URL ?? "http://localhost:8080",
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    sourceRollupApiKey: env.VITE_V5_ARCHIVE_NODE_API_KEY || env.VITE_NODE_API_KEY || undefined,
    l1ChainId,
    l1Chain: l1ChainFor(l1ChainId),
    rpId: selectWebPasskeyRpId(env),
    rpName: env.VITE_PASSKEY_RP_NAME ?? PASSKEY_RP_NAME,
    l1RpcUrl: env.VITE_L1_RPC_URL ?? "http://localhost:8545",
    swapRouteShowcase: env.VITE_FRESH_ADDRESS_SHOWCASE === "true",
    ethereumMainnetRpcUrl: env.VITE_ETHEREUM_MAINNET_RPC_URL || undefined,
    optimismRpcUrl: env.VITE_OPTIMISM_RPC_URL || undefined,
    fpcRefuelThreshold: env.VITE_FPC_REFUEL_THRESHOLD
      ? BigInt(env.VITE_FPC_REFUEL_THRESHOLD) * 10n ** 18n
      : CLAIM_FPC_FUNDING[network].refuelBelow,
    accountServiceUrl: "/svc/account",
    pricesUrl: "/svc/prices",
    marketUrl: "/svc/market",
    accountServiceTestMode: resolveAccountServiceTestMode(env, network),
    enclaveUrl: defaultEnclaveUrl(env, network),
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
    predicate: resolvePredicateConfig(env, network),
  }
}

export interface ResolveBootConfigInput {
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
  runtime?: RuntimeEndpoints
  readEndpointOverrides?: () => EndpointOverrides
  bakedProfile?: unknown
  bakedFeatures?: unknown
  demoStorage?: boolean
  swapChainId?: number
}

export interface WebBootConfig {
  config: WebWalletConfig
  contractServiceOptions: ContractServiceOptions
  liveProfilePortal(): Promise<string>
  bootedFromBakedProfile: boolean
  customProfileUrl?: string
  bakedProfile?: {
    publishedAt: string
    current: string
    forced: boolean
    expired: boolean
    liveFailure?: { code: ConfigProfileErrorCode; message: string }
  }
}

function mergeProfileConfig(
  env: Record<string, string | undefined>,
  base: BaseWebWalletConfig,
  boot: WalletProfileBoot,
  features: Features,
  readOverrides: () => EndpointOverrides,
): WebWalletConfig {
  const oxideProfile = assertProfilePolicy(boot, base.network)
  const stored = readOverrides()
  const node = resolveEndpoint(stored.node, env.VITE_NODE_URL || boot.nodeUrl)
  const l1Rpc = resolveEndpoint(stored.l1Rpc, env.VITE_L1_RPC_URL || boot.version.l1RpcUrl)
  const enclave = resolveEndpoint(stored.enclave, defaultEnclaveUrl(env, base.network))
  const snapshotNode = features.v5Snapshot?.nodeUrl
  const archiveNode = snapshotNode ?? (env.VITE_V5_ARCHIVE_NODE_URL || undefined)
  const sharedSourceNode = new Set(
    boot.sourceRollups.map((source) => archiveNode ?? source.nodeUrl),
  )
  const sourceNode = resolveEndpoint(
    stored.sourceNode,
    sharedSourceNode.size === 1 ? [...sharedSourceNode][0] : "",
  )
  const sourceNodeUrl = stored.sourceNode ?? archiveNode
  const sourceRollups = sourceNodeUrl
    ? boot.sourceRollups.map((source) => ({ ...source, nodeUrl: sourceNodeUrl }))
    : boot.sourceRollups
  const sourceRollupNodes = retiredRollupNodes(boot.profile)
  for (const source of sourceRollups) {
    for (const { portal } of source.pins)
      sourceRollupNodes.set(portal.toLowerCase(), source.nodeUrl)
  }
  return {
    ...base,
    nodeUrl: node.url,
    nodeApiKey:
      (node.provenance.source === "settings" ? stored.nodeApiKey : undefined) ??
      (node.provenance.isDefault ? env.VITE_NODE_API_KEY || undefined : undefined),
    sourceRollupApiKey:
      sourceNode.provenance.isDefault && !snapshotNode
        ? env.VITE_V5_ARCHIVE_NODE_API_KEY || env.VITE_NODE_API_KEY || undefined
        : undefined,
    l1RpcUrl: l1Rpc.url,
    enclaveUrl: enclave.url,
    endpoints: {
      node: node.provenance,
      sourceNode: sourceNode.provenance,
      l1Rpc: l1Rpc.provenance,
      enclave: enclave.provenance,
    },
    nodeEndpointDigest: customDigest(node),
    sourceNodeEndpointDigest: customDigest(sourceNode),
    profileRollupVersion: boot.profile.shared.rollupVersion,
    accountServiceUrl: accountServiceFrom(boot),
    xmtpEnv: boot.profile.shared.xmtpEnv,
    oxideProfile,
    sourceRollupNodes,
    sourceRollups,
    sourceRollupIssues: boot.sourceRollupIssues,
    claimFpcAddress: boot.snapshot.contracts.claimFpc?.address,
    assets: boot.version.assets ?? [],
    features,
    holdings: boot.version.holdings,
    portals: boot.version.portals,
    holdingCopy: boot.version.holdingCopy ?? {},
    invest: boot.version.invest,
    investCopy: boot.version.investCopy ?? {},
  }
}

function resolveEndpoint(
  stored: string | undefined,
  fallback: string,
): { url: string; provenance: EndpointProvenance } {
  const [url, source]: [string, EndpointSource] = stored
    ? [stored, "settings"]
    : [fallback, "default"]
  const defaultNormalized = tryNormalizeEndpoint(fallback)
  const isDefault =
    source === "default" ||
    (defaultNormalized !== undefined && tryNormalizeEndpoint(url) === defaultNormalized)
  return { url, provenance: { source, isDefault } }
}

function customDigest({ url, provenance }: { url: string; provenance: EndpointProvenance }) {
  return provenance.isDefault ? undefined : endpointDigest(tryNormalizeEndpoint(url) ?? url)
}

function accountServiceFrom(boot: WalletProfileBoot): string {
  const served = boot.version.accountServiceUrl
  const url = new URL(served)
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
  return local && (url.port === "5060" || url.port === "5061") ? "/svc/account" : served
}

export async function resolveBootConfig(
  input: ResolveBootConfigInput = {},
): Promise<WebBootConfig> {
  const env = input.env ?? import.meta.env
  const runtime = hostConfiguration(env, input.runtime ?? runtimeEndpoints())

  const network = resolveNetwork(env)

  if (runtime.configProfileUrl) assertHostProfileUrl(runtime.configProfileUrl, network)
  const profileUrl = runtime.configProfileUrl || env.VITE_CONFIG_PROFILE_URL
  if (!profileUrl) {
    throw new WalletError(
      "config.invalid",
      "VITE_CONFIG_PROFILE_URL is not set — the wallet boots from a config profile and has no " +
        "other address source.",
    )
  }

  const request = {
    profileUrl,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID,
    network,
  }
  const featuresRead = (expectedProfileId: string) =>
    loadWalletFeatures({
      profileUrl,
      expected: { profileId: expectedProfileId, network },
      baked: input.bakedFeatures,
      forceBaked: runtime.bootFromBakedProfile,
      fetchImpl: input.fetchImpl,
      now: input.now,
    })
  const early = request.expectedProfileId ? featuresRead(request.expectedProfileId) : undefined
  const boot: WalletProfileBoot = await resolveWalletProfile({
    ...request,
    bakedProfile: input.bakedProfile,
    forceBakedProfile: runtime.bootFromBakedProfile,
    fetchImpl: input.fetchImpl,
    now: input.now,
  })

  if (input.demoStorage) await openWalletStore(DEMO_ROLLUP, { persistent: false })

  for (const issue of boot.sourceRollupIssues) {
    console.warn(
      `[bootConfig] migration source unavailable at ${issue.profileUrl} ` +
        `(${issue.code}: ${issue.message})`,
    )
  }
  const bakedProfile: WebBootConfig["bakedProfile"] = boot.bootedFromBakedProfile
    ? {
        publishedAt: boot.profile.publishedAt,
        current: boot.versionId,
        forced: !boot.liveFailure,
        expired: boot.bakedProfileExpired === true,
        ...(boot.liveFailure ? { liveFailure: boot.liveFailure } : {}),
      }
    : undefined
  if (bakedProfile) {
    const why = bakedProfile.liveFailure
      ? `config service unreachable (${bakedProfile.liveFailure.message})`
      : `the host asked for the shipped configuration${bakedProfile.expired ? " (expired)" : ""}`
    console.warn(
      `[bootConfig] ${why}; booting on the baked profile "${boot.profile.profileId}" version ` +
        `${bakedProfile.current}, published ${bakedProfile.publishedAt}`,
    )
  }

  const customProfileUrl =
    runtime.configProfileUrl && !boot.bootedFromBakedProfile ? runtime.configProfileUrl : undefined
  if (customProfileUrl) {
    console.warn(
      `[bootConfig] running on the configuration at ${customProfileUrl}, set on this device — not ` +
        "zk.money's own",
    )
  }

  const features = await (early ?? featuresRead(boot.profile.profileId))
  if (features.issue)
    console.warn(
      `[bootConfig] features document ${
        features.bootedFromBaked
          ? "unreachable; booting on the baked copy"
          : "not read; every feature is off"
      } ` + `(${features.issue.code}: ${features.issue.message})`,
    )
  for (const { id, reason } of features.rejected)
    console.warn(`[bootConfig] feature "${id}" is off: ${reason}`)

  const base = { ...loadConfig(env), swapChainId: input.swapChainId }
  const merged = mergeProfileConfig(
    env,
    base,
    boot,
    features.features,
    input.readEndpointOverrides ?? readEndpointOverrides,
  )
  const artifacts = createArtifactCatalog({
    profileUrl,
    profileId: boot.profile.profileId,
    versionId: boot.versionId,
    expectedSha256: boot.version.artifactManifestSha256,
    fetchImpl: input.fetchImpl,
  })
  const resolveClassArtifact = createClassArtifactResolver(artifacts.resolvePin, input.fetchImpl)
  return {
    config: merged,
    contractServiceOptions: {
      source: "profile",
      config: boot.snapshot,
      resolveClassArtifact,
      listClassIds: artifacts.classIds,
      oxideEnvProfile: merged.oxideProfile,
    },
    liveProfilePortal: async () =>
      assertProfilePolicy(
        await resolveWalletProfile({ ...request, fetchImpl: input.fetchImpl }),
        network,
      ).portal,
    bootedFromBakedProfile: boot.bootedFromBakedProfile,
    ...(bakedProfile ? { bakedProfile } : {}),
    ...(customProfileUrl ? { customProfileUrl } : {}),
  }
}

export { l1Transport } from "@obsidion/front-core"
