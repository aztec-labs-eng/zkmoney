import { selectWebPasskeyRpId } from "@obsidion/passkey-web"
import { bakedOhttpPin } from "virtual:baked-config-profile"
import {
  Network,
  ccipReadOver,
  createClassArtifactResolver,
  type CreateNodeOptions,
} from "@obsidion/sdk"
import {
  createArtifactCatalog,
  parseOhttpPin,
  parseServedProfile,
  retiredRollupNodes,
  resolveWalletProfile,
  resolveWalletProfileDocument,
  type ConfigProfileErrorCode,
  type WalletSourceRollup,
  type WalletSourceRollupIssue,
  type Features,
  type ConfigVersion,
  type HoldingWords,
  type OhttpPin,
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
  type RelayedKind,
} from "./endpointOverrides"
import { getDesktopL1Bridge } from "../platform/desktopBridge"
import {
  CLAIM_FPC_FUNDING,
  l1ChainIdForNetwork,
  PASSKEY_RP_NAME,
  ZKJWT_VKEY_HASH,
} from "@obsidion/core/constants"
import type { SavingsPortal } from "@obsidion/core/oxide"
import type { ContractServiceOptions, OxideEnvProfile } from "@obsidion/core/types"
import {
  assertHostProfileUrl,
  assertProfilePolicy,
  parseNetwork,
  pinOhttpTargets,
  resolveOhttpRoute,
  withoutGatewayKeys,
  type OhttpRoute,
} from "./profilePolicy"
import { loadWalletFeatures } from "./walletFeatures"
import {
  PredicateScreeningService,
  WalletError,
  createOhttpFetch,
  passThroughScreener,
  type AddressScreener,
  type OhttpFetchOptions,
  type PredicateScreeningConfig,
} from "@obsidion/front-core"
import { http } from "viem"
import { foundry, mainnet, sepolia, type Chain } from "viem/chains"

export type EndpointSource = "settings" | "default"

/** An asset the profile lists: an oxide deployment in the same manifest as the wallet token's. */
export type ProfileAsset = NonNullable<ConfigVersion["assets"]>[number]
export type { HoldingWords }
/** What the wallet calls each holding, by holding id. */
export type HoldingCopy = Readonly<Record<string, HoldingWords>>

/** Who chose an endpoint's URL, and whether it normalizes to the build/profile default's. */
export interface EndpointProvenance {
  source: EndpointSource
  isDefault: boolean
}

/** Where the wallet's OHTTP relay and gateway are, and the gateway's keys. */
export type OhttpConfig = Omit<OhttpFetchOptions, "fetchImpl"> & OhttpRoute

export type WebWalletConfig = {
  network: Network
  nodeUrl: string
  /**
   * Key for a gateway-fronted node, sent as `x-api-key` on every JSON-RPC request. The build's key
   * ships in the public bundle by design, so the gateway key must be origin-restricted or
   * disposable. Empty means the node is open, which is what sandbox is. A key goes only to the URL
   * it came with: the build's to the default node, a Settings key to the node saved beside it. A
   * build that pins OHTTP carries no key for the default node: its gateway injects one.
   */
  nodeApiKey?: string
  /**
   * The build's key alone, for the profile's retired rollup nodes: they sit behind the same gateway
   * as the default node, and a Settings key never leaves the node it was saved beside. A pinned
   * build reads only `VITE_V5_ARCHIVE_NODE_API_KEY`, as these nodes are dialed directly.
   */
  sourceRollupApiKey?: string
  /**
   * Per endpoint, provenance and default-equality. `source` drives the recovery actions; the
   * node's `isDefault` also decides its PXE store and scan cursors, and whether it takes the build's
   * API key.
   */
  endpoints: Record<EndpointKind, EndpointProvenance>
  /** Digest of the node's normalized endpoint; set only when the node is not the default. */
  nodeEndpointDigest?: string
  /** The same for the old network's node, for the source rollup's PXE store. */
  sourceNodeEndpointDigest?: string
  /** The profile's `shared.rollupVersion`: checked by the rollup-skew report; a paylink from any other is retired. */
  profileRollupVersion: string
  /**
   * The oxide env-registry profile EVERY consumer must use — ContractService's
   * address overlay, tag resolution, a1 onboarding and the SIPA rail alike.
   * Resolved once here so no call site re-derives a manifest URL.
   */
  oxideProfile: OxideEnvProfile
  /**
   * Source node for each lowercase portal selected by supported profile history. A saved old-network
   * node replaces the node of every rollup a cutover left.
   */
  sourceRollupNodes?: ReadonlyMap<string, string>
  /** The rollups a cutover left, each with its version's contracts. */
  sourceRollups?: readonly WalletSourceRollup[]
  /**
   * The previous-generation profiles boot could not read. Their rollups, and every older one, are
   * missing from `sourceRollups`, so nothing here can say their deployments hold nothing.
   */
  sourceRollupIssues?: readonly WalletSourceRollupIssue[]
  /** L1 chain the accounts and the Registry live on. */
  l1ChainId: number
  /** Viem chain for `l1ChainId` (TEE signer source, injected-wallet clients). */
  l1Chain: Chain
  rpId: string
  rpName: string
  l1RpcUrl: string
  /** ClaimFPC fee-juice balance (wei) under which the wallet attempts a post-tx `refuel`. */
  fpcRefuelThreshold: bigint
  /**
   * The deployment's ClaimFPC, off the profile snapshot. Registration names it as the L2 recipient
   * oxide's NamePortal reports a claimed name to, which is what admits the account to the
   * registration-gated rail. Absent only where no snapshot resolved (demo mode).
   */
  claimFpcAddress?: string
  accountServiceUrl: string
  /** Always empty: the wallet names no campaign. */
  campaignUrl: string
  /**
   * Skip the account-service attestation gate. Only valid against an
   * `IS_TEST_MODE=true` instance: the browser has no App Attest, so a client
   * without it cannot satisfy a live gate. Defaults ON only for sandbox; any
   * other network must set it explicitly, and mainnet refuses it outright.
   */
  accountServiceTestMode: boolean
  /**
   * Base URL of the enclave fleet that co-signs every token's operations; `/rpc` is appended. Empty
   * means "use each deployment's manifest enclaveUrl verbatim".
   */
  enclaveUrl: string
  /** Real WASM proving in the browser (overrides the per-network default). */
  proverEnabled: boolean
  /** XMTP network from the selected config profile. */
  xmtpEnv: "local" | "dev" | "production"
  /**
   * Google OAuth web client id for email-locked paylink claims (OIDC id_token popup). Unset means
   * the /link view offers no in-browser email claim and hands off to the app.
   */
  googleClientId?: string
  /**
   * Predicate L1 address screening. Undefined means screening is off (every address passes) —
   * allowed everywhere except mainnet, which refuses to build unscreened. Must be the same
   * policy oxide's relayer enforces, or the client verdict and the relayer's disagree.
   */
  predicate?: PredicateScreeningConfig
  /** The version's assets, the wallet token among them. Empty where the profile lists none. */
  assets: ProfileAsset[]
  /** The wallet features on top of the profile's deployment, from the features document. */
  features: Features
  /**
   * The holding features the wallet shows, in order. Undefined where the profile carries no list:
   * the pinned deployment's default then shows.
   */
  holdings: readonly string[] | undefined
  /** What the profile says each portal is. Undefined: the manifest's features split the rows. */
  portals: { main: readonly string[]; savings: readonly SavingsPortal[] } | undefined
  /** Empty where the profile carries none. */
  holdingCopy: HoldingCopy
  /**
   * The build's OHTTP relay and gateway. Absent, every request goes direct. `degraded` marks the
   * stand-in relay the profile can pick.
   */
  ohttp?: OhttpConfig
  /** The page's one OHTTP fetch, which boot builds from `ohttp`. Read it through `ohttpFetchOf`. */
  ohttpFetch?: typeof fetch
}

/** Viem chain for an L1 chain id; unknown ids get a generic local-chain shape. */
export function l1ChainFor(chainId: number): Chain {
  switch (chainId) {
    case mainnet.id:
      return mainnet
    case sepolia.id:
      return sepolia
    case foundry.id:
      return foundry
    default:
      return { ...foundry, id: chainId, name: `Chain ${chainId}` }
  }
}

/**
 * Fail closed: the bypass defaults on only where the account-service itself is
 * a test-mode instance (sandbox). A testnet/mainnet build that never sets the
 * flag gets the real gate; mainnet refuses an explicit bypass.
 */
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

/**
 * The staging/mainnet enclaves are HTTPS hosts serving `Access-Control-Allow-Origin: *`, so the
 * browser dials the manifest's own `enclaveUrl` — the URL the attestation triple binds to the
 * portal and pcr0 — and no proxy sits in between. Sandbox is the exception: the mock TEE is
 * CORS-free, so it rides the same-origin `/svc/enclave` vite proxy. Any other tier whose enclave
 * predates the CORS fix — oxide's dev tier, notably — sets `VITE_ENCLAVE_URL=/svc/enclave`
 * explicitly and points the proxy at that tier's host via `ENCLAVE_TARGET`.
 */
function defaultEnclaveUrl(env: Record<string, string | undefined>, network: Network): string {
  return env.VITE_ENCLAVE_URL ?? (network === Network.SANDBOX ? "/svc/enclave" : "")
}

/**
 * Screening arms on the verification hash; the chain then becomes mandatory too. The API key is
 * optional: the AWS slot's same-origin `/svc/predicate` proxy injects it server-side, while a
 * direct dial (dev `.env.local`, the Vercel slot's pass-through rewrite) bakes it via
 * `VITE_PREDICATE_API_KEY`. A committed `VITE_PREDICATE_CHAIN`/`_BASE_URL` alone is inert, not a
 * misconfiguration. Predicate serves no CORS headers, so the default base is the same-origin
 * `/svc/predicate` proxy (vite dev/preview; the deployed slot's CDN behavior/rewrite — its
 * upstream is what picks the Predicate tier there). `VITE_PREDICATE_BASE_URL` overrides for a
 * direct dial.
 */
function resolvePredicateConfig(
  env: Record<string, string | undefined>,
  network: Network,
): PredicateScreeningConfig | undefined {
  // Kill switch for tiers whose vars keep the policy configured (staging). Mainnet never
  // runs unscreened, so an explicit disable there is a misconfiguration, not a choice.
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

/**
 * The desktop launcher's configuration setting, which it writes into index.html as
 * `window.__ZKMONEY_ENDPOINTS__` ahead of the module scripts. Only these keys are read, and only in
 * a desktop build running under the launcher (`hostConfiguration`).
 */
export type RuntimeEndpoints = {
  /**
   * Where to fetch the config profile, in place of `VITE_CONFIG_PROFILE_URL`. The document decides
   * every contract address the wallet uses and carries no signature, so this is the one injected
   * key that can cost a user their funds; the host that injects it owns that warning. The checks
   * that still run — shape, identity, network, schema, expiry, the mainnet policy — are format
   * checks any author can satisfy, so they bound mistakes, not malice.
   */
  configProfileUrl?: string
  /** Boot from the profile baked into this build, whatever the live document says. */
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

/**
 * What the host may change: nothing on the hosted bundle, whose build lacks the desktop flag, nor
 * on any page the launcher does not serve. The switch starts the wallet without fetching, so a URL
 * beside it is unused.
 */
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

/**
 * Env-resolved half; the oxide pointer and the endpoint facts only exist once the profile has
 * supplied the defaults, so `mergeProfileConfig` completes it.
 */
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
  | "ohttp"
  | "ohttpFetch"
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
    // Whole fee-juice units (1 FJ = 1e18 wei).
    fpcRefuelThreshold: env.VITE_FPC_REFUEL_THRESHOLD
      ? BigInt(env.VITE_FPC_REFUEL_THRESHOLD) * 10n ** 18n
      : CLAIM_FPC_FUNDING[network].refuelBelow,
    // Same-origin dev-server proxy (vite.config.ts) — browsers refuse the raw
    // 5060 port (SIP, restricted).
    accountServiceUrl: "/svc/account",
    campaignUrl: "",
    accountServiceTestMode: resolveAccountServiceTestMode(env, network),
    enclaveUrl: defaultEnclaveUrl(env, network),
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
    googleClientId: env.VITE_GOOGLE_CLIENT_ID || undefined,
    predicate: resolvePredicateConfig(env, network),
  }
}

/** Test injections; every default reads the build's own `import.meta.env`. */
export interface ResolveBootConfigInput {
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
  /** The host's configuration setting; defaults to reading the desktop launcher's global. */
  runtime?: RuntimeEndpoints
  /** Settings-stored endpoint overrides; defaults to reading this browser's localStorage. */
  readEndpointOverrides?: () => EndpointOverrides
  /** The profile baked into this build; the app tree passes the virtual module's export. */
  bakedProfile?: unknown
  /** The features document baked into this build. */
  bakedFeatures?: unknown
  /** Demo mode: its own partition and an in-memory wallet database; nothing persistent is touched. */
  demoStorage?: boolean
}

export interface WebBootConfig {
  config: WebWalletConfig
  contractServiceOptions: ContractServiceOptions
  /** The portal the live profile pins now, read with the boot's expectations. */
  liveProfilePortal(): Promise<string>
  /** The version's zkJWT vkey hash differs from the bundled one. Reported at boot, never gating. */
  zkJwtVkeySkew: boolean
  /** The build's baked profile booted the wallet: the service was unreachable, or the host asked. */
  bootedFromBakedProfile: boolean
  /**
   * The host pointed the wallet at this profile URL and a document from it booted the wallet. Set
   * only when that document is what the wallet is actually running on — a fallback to the baked
   * copy reports `bakedProfile` instead.
   */
  customProfileUrl?: string
  /** Set on a snapshot boot: what the wallet is running on and why. */
  bakedProfile?: {
    publishedAt: string
    current: string
    /** The host (the desktop launcher's setting) chose the snapshot; nothing was fetched. */
    forced: boolean
    /** The snapshot has passed its `expiresAt` — only a forced boot gets this far. */
    expired: boolean
    /** The live failure the snapshot stood in for; absent on a forced boot. */
    liveFailure?: { code: ConfigProfileErrorCode; message: string }
  }
}

/**
 * Saved and build overrides take precedence for node and L1 RPC. The account service comes from
 * the profile. The analytics endpoint is read at module scope, outside this config.
 */
function mergeProfileConfig(
  env: Record<string, string | undefined>,
  base: BaseWebWalletConfig,
  boot: WalletProfileBoot,
  features: Features,
  readOverrides: () => EndpointOverrides,
): WebWalletConfig {
  // The version's pointer, alone: nothing outside the document supplies or overrides it.
  const oxideProfile = assertProfilePolicy(boot, base.network)
  // One read, so the three endpoints come from one record even while another tab saves.
  const stored = readOverrides()
  // `||`, not `??`: the deploy script writes every allow-listed key into .env.production even
  // when the operator left it unset, so an omitted var arrives as "" rather than undefined.
  const node = resolveEndpoint(stored.node, env.VITE_NODE_URL || boot.nodeUrl)
  const l1Rpc = resolveEndpoint(stored.l1Rpc, env.VITE_L1_RPC_URL || boot.version.l1RpcUrl)
  const enclave = resolveEndpoint(stored.enclave, defaultEnclaveUrl(env, base.network))
  // The retired rollup is read through the old-network node saved in Settings, else the
  // `v5Snapshot` feature's node, else the v5 archive node the build names, over the node its
  // profile document recorded: anchor-block reads need a node that keeps all historical state. The
  // saved node is the default when it matches the one node the retired rollups would otherwise
  // share. The snapshot takes no gateway key.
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
    // A stored URL the normalizer refuses still gets a stable digest; the dial fails later.
    nodeEndpointDigest: customDigest(node),
    sourceNodeEndpointDigest: customDigest(sourceNode),
    profileRollupVersion: boot.profile.shared.rollupVersion,
    // A loopback origin keeps `loadConfig`'s value — sandbox's browser-restricted port needs the
    // same-origin proxy, which a document (absolute URLs only) cannot express.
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
  }
}

/**
 * One endpoint's URL and provenance: the stored override, else the build/profile default.
 * `isDefault` compares normalized forms, so a retyped default still counts as the default and a
 * same-origin URL with another path does not. A default that is not an absolute URL (the enclave's
 * `""` or `/svc/enclave`) makes any override custom.
 */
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

/** Browser-restricted SIP ports reach the profile's local service through the app proxy. */
function accountServiceFrom(boot: WalletProfileBoot): string {
  const served = boot.version.accountServiceUrl
  const url = new URL(served)
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
  return local && (url.port === "5060" || url.port === "5061") ? "/svc/account" : served
}

/**
 * The app's one boot path: `VITE_CONFIG_PROFILE_URL` names the profile, or a host override replaces
 * it; a build with neither does not boot.
 */
export async function resolveBootConfig(
  input: ResolveBootConfigInput = {},
): Promise<WebBootConfig> {
  const env = input.env ?? import.meta.env
  const runtime = hostConfiguration(env, input.runtime ?? runtimeEndpoints())

  // resolveWalletProfile needs the network before any config is built.
  const network = resolveNetwork(env)

  if (runtime.configProfileUrl) assertHostProfileUrl(runtime.configProfileUrl, network)
  // The expected profile id is NOT overridable alongside the URL: it is what makes an overridden
  // URL serve this build's profile rather than some other one.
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
    expectedZkJwtVkeyHash: ZKJWT_VKEY_HASH,
  }
  // Read beside the profile, so the two requests overlap.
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

  // A wallet's database, named after the profile's rollup, opens only once its tab is the active
  // tab; demo mode's opens here.
  if (input.demoStorage) await openWalletStore(DEMO_ROLLUP, { persistent: false })

  if (boot.zkJwtVkeySkew) {
    console.error(
      `[bootConfig] zkJWT vkey skew: profile "${boot.profile.profileId}" serves ` +
        `${boot.version.vkeys?.zkJwtVkeyHash}, this build bundles ${ZKJWT_VKEY_HASH}`,
    )
  }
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

  const ignored = (why: string) =>
    console.warn(`[bootConfig] profile "${boot.profile.profileId}" ${why}; ignored`)
  const ohttp = resolveOhttpRoute(readOhttpPin(bakedOhttpPin), boot.profile.ohttp, ignored)
  if (!ohttp && boot.profile.ohttp) {
    console.warn("[bootConfig] the profile names an OHTTP gateway this build does not pin; direct")
  }

  // A pinned build's gateway holds the node and Predicate keys; the build refuses to carry them.
  const keyEnv = ohttp ? withoutGatewayKeys(env) : env
  const merged = mergeProfileConfig(
    keyEnv,
    loadConfig(keyEnv),
    ohttp ? withPinnedTargets(env, boot, input.bakedProfile, request, ignored) : boot,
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
    config: ohttp ? { ...merged, ohttp, ohttpFetch: createOhttpFetch(ohttp) } : merged,
    contractServiceOptions: {
      source: "profile",
      config: boot.snapshot,
      resolveClassArtifact,
      listClassIds: artifacts.classIds,
      // The config's own pointer, so ContractService and every other oxide consumer read one value.
      oxideEnvProfile: merged.oxideProfile,
    },
    liveProfilePortal: async () =>
      assertProfilePolicy(
        await resolveWalletProfile({ ...request, fetchImpl: input.fetchImpl }),
        network,
      ).portal,
    zkJwtVkeySkew: boot.zkJwtVkeySkew,
    bootedFromBakedProfile: boot.bootedFromBakedProfile,
    ...(bakedProfile ? { bakedProfile } : {}),
    ...(customProfileUrl ? { customProfileUrl } : {}),
  }
}

/**
 * The boot with its OHTTP target URLs from the baked profile, and its source rollups judged
 * against the node it reads.
 */
function withPinnedTargets(
  env: Record<string, string | undefined>,
  boot: WalletProfileBoot,
  bakedProfile: unknown,
  expect: { expectedProfileId?: string; network: string },
  ignored: (why: string) => void,
): WalletProfileBoot {
  if (boot.bootedFromBakedProfile) return boot
  let baked: ConfigVersion
  try {
    baked = resolveWalletProfileDocument(parseServedProfile(bakedProfile, { ignoreExpiry: true }), {
      source: "the baked profile",
      expectedProfileId: expect.expectedProfileId ?? "",
      network: expect.network,
    }).version
  } catch (cause) {
    throw new WalletError(
      "config.invalid",
      "this build pins OHTTP, but its baked profile cannot name the OHTTP targets",
      { cause },
    )
  }
  // A build-time URL wins over both, so a live one that differs there changes nothing.
  const live = {
    ...boot.version,
    ...(env.VITE_NODE_URL ? { nodeUrl: baked.nodeUrl } : {}),
    ...(env.VITE_L1_RPC_URL ? { l1RpcUrl: baked.l1RpcUrl } : {}),
  }
  const urls = pinOhttpTargets(baked, live, ignored)
  const activeNode = env.VITE_NODE_URL || urls.nodeUrl
  return {
    ...boot,
    nodeUrl: urls.nodeUrl,
    version: { ...boot.version, ...urls },
    sourceRollups: boot.sourceRollups.filter((source) => source.nodeUrl !== activeNode),
  }
}

function readOhttpPin(pin: unknown): OhttpPin | undefined {
  if (pin === undefined) return undefined
  try {
    return parseOhttpPin(pin)
  } catch (cause) {
    throw new WalletError("config.invalid", "the build's OHTTP pin is invalid", { cause })
  }
}

/**
 * The page's OHTTP fetch, or undefined when the build names no relay. A config that names a relay
 * but holds no fetch is refused, so no client goes direct by mistake.
 */
export function ohttpFetchOf(config: WebWalletConfig): typeof fetch | undefined {
  if (!config.ohttp) return undefined
  if (!config.ohttpFetch) {
    throw new WalletError("invariant", "the build names an OHTTP relay, but the page has no fetch")
  }
  return config.ohttpFetch
}

/** The OHTTP fetch for an endpoint the build or profile chose. A URL the user set goes direct. */
export function endpointFetch(
  config: WebWalletConfig,
  kind: RelayedKind,
): typeof fetch | undefined {
  const fetchImpl = ohttpFetchOf(config)
  return fetchImpl && config.endpoints[kind].isDefault ? fetchImpl : undefined
}

export function nodeOptions(config: WebWalletConfig): CreateNodeOptions {
  return { fetchImpl: endpointFetch(config, "node") }
}

/**
 * The page's address screener. Over OHTTP the gateway reaches Predicate and adds its key, so a
 * same-origin proxy base is dropped for the service's absolute default.
 */
export function addressScreener(config: WebWalletConfig): AddressScreener {
  if (!config.predicate) return passThroughScreener
  const fetchImpl = ohttpFetchOf(config)
  if (!fetchImpl) return new PredicateScreeningService(config.predicate)
  const { baseUrl, ...rest } = config.predicate
  const absolute = baseUrl !== undefined && /^https?:\/\//i.test(baseUrl)
  return new PredicateScreeningService(absolute ? config.predicate : rest, fetchImpl)
}

/** The gateway's `l1` batch cap: the most calls one relayed JSON-RPC body may carry. */
const OHTTP_L1_BATCH_SIZE = 100

/**
 * The L1 transport every browser-side public client shares — one seam for endpoint policy.
 * Same-tick requests coalesce into one JSON-RPC batch, so parallel reads cost one round trip.
 * Over OHTTP a batch fits the gateway's cap, and viem never retries: the caller's backoff does.
 */
export function l1Transport(config: WebWalletConfig) {
  const fetchFn = endpointFetch(config, "l1Rpc")
  if (!fetchFn) return http(config.l1RpcUrl, { timeout: 15_000, batch: true })
  return http(config.l1RpcUrl, {
    timeout: 15_000,
    batch: { batchSize: OHTTP_L1_BATCH_SIZE },
    retryCount: 0,
    fetchFn,
  })
}

/** A public client's `ccipRead` option: the CCIP-read gateway request goes over OHTTP too. */
export function ccipRead(config: WebWalletConfig) {
  const fetchImpl = ohttpFetchOf(config)
  return fetchImpl ? ccipReadOver(fetchImpl) : undefined
}
