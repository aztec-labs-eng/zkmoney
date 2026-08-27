import { Network } from "@obsidion/sdk"
import {
  DEFAULT_FPC_REFUEL_THRESHOLD,
  l1ChainIdForNetwork,
  OXIDE_ENV_PROFILES,
} from "@obsidion/core/constants"
import type { OxideEnvProfile } from "@obsidion/core/types"
import type { PredicateScreeningConfig } from "@obsidion/front-core"
import { http } from "viem"
import { foundry, mainnet, sepolia, type Chain } from "viem/chains"

export type WebWalletConfig = {
  network: Network
  nodeUrl: string
  /**
   * Key for a gateway-fronted node, sent as `x-api-key` on every JSON-RPC request. It ships in
   * the public bundle by design, so the gateway key must be origin-restricted or disposable.
   * Empty means the node is open, which is what sandbox is.
   */
  nodeApiKey?: string
  /** The pointer URL ContractService resolves to the versioned address document. */
  addressRegistryUrl: string
  /**
   * The oxide env-registry profile EVERY consumer must use — ContractService's
   * address overlay, tag resolution, a1 onboarding and the SIPA rail alike.
   * Resolved once here so no call site re-derives a manifest URL.
   */
  oxideProfile: OxideEnvProfile
  /** L1 chain the accounts and the Registry live on. */
  l1ChainId: number
  /** Viem chain for `l1ChainId` (TEE signer source, injected-wallet clients). */
  l1Chain: Chain
  rpId: string
  rpName: string
  l1RpcUrl: string
  /** ClaimFPC fee-juice balance (wei) under which the wallet attempts a post-tx `refuel`. */
  fpcRefuelThreshold: bigint
  accountServiceUrl: string
  /**
   * Launch-campaign API base for the admission check at wallet entry
   * (/api/admission/verify, bootstrap-key signed). Empty disables the gate —
   * every passkey enters, for sandbox and self-hosted setups with no campaign.
   */
  campaignUrl: string
  /**
   * Skip the account-service attestation gate. Only valid against an
   * `IS_TEST_MODE=true` instance: the browser has no App Attest, so a client
   * without it cannot satisfy a live gate. Defaults ON only for sandbox; any
   * other network must set it explicitly, and mainnet refuses it outright.
   */
  accountServiceTestMode: boolean
  /**
   * TEE enclave base URL (co-signer for asserted-token operations); `/rpc` is
   * appended. Empty means "use the manifest's own enclaveUrl verbatim".
   */
  enclaveUrl: string
  /** Real WASM proving in the browser (overrides the per-network default). */
  proverEnabled: boolean
  /**
   * Pots and groups (shared-balance paylinks), default off. Gates the create-flow entry and the
   * /link split view; the codec always decodes split fragments, so a flag-off build shows
   * "not enabled in this build" instead of a decode error.
   */
  splitLinksEnabled: boolean
  /**
   * XMTP network. Matches mobile's mapping — `XmtpClientManager.getInstance` defaults every build
   * to `"dev"` — so web and mobile land on the same messaging network for the same account.
   * `VITE_XMTP_ENV` overrides.
   */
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
}

const XMTP_ENVS = ["local", "dev", "production"] as const

function resolveXmtpEnv(
  env: Record<string, string | undefined>,
  network: Network,
): WebWalletConfig["xmtpEnv"] {
  const raw = env.VITE_XMTP_ENV ?? (network === Network.MAINNET ? "production" : "dev")
  if (!(XMTP_ENVS as readonly string[]).includes(raw)) {
    throw new Error(`Unknown VITE_XMTP_ENV "${raw}" (expected ${XMTP_ENVS.join("|")})`)
  }
  return raw as WebWalletConfig["xmtpEnv"]
}

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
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
 * Sandbox has no baked profile — its manifest is whatever the local
 * address-registry serves. Every other network takes the shipped
 * `OXIDE_ENV_PROFILES` entry, and `VITE_OXIDE_*` overrides any of it (a
 * locally-served manifest copy, or a different oxide stream, without a rebuild).
 */
function resolveOxideProfile(
  env: Record<string, string | undefined>,
  network: Network,
  registryUrl: string,
): OxideEnvProfile {
  const baked =
    network === Network.SANDBOX
      ? // "v4" is the key `deploySandboxOxide.ts` writes into the local manifest's
        // `versions` map — an oxide stream label, unrelated to the aztec version.
        { manifestUrl: `${registryUrl}/oxide/sandbox.json`, version: "v4" }
      : OXIDE_ENV_PROFILES[network]
  const manifestUrl = env.VITE_OXIDE_MANIFEST_URL || baked?.manifestUrl
  const version = env.VITE_OXIDE_VERSION || baked?.version
  if (!manifestUrl || !version) {
    throw new Error(
      `No oxide manifest profile for network "${network}" — set VITE_OXIDE_MANIFEST_URL ` +
        `and VITE_OXIDE_VERSION. Tag resolution, onboarding and the token address all read it.`,
    )
  }
  const expectedGitSha = env.VITE_OXIDE_EXPECTED_GIT_SHA || baked?.expectedGitSha
  // The mainnet manifest gate is fatal-on-sha (core `extractOxideEnvTuple`); without a sha to
  // compare it silently degrades to schema-only, so the build must carry one.
  if (network === Network.MAINNET && !expectedGitSha) {
    throw new Error(
      "Mainnet requires VITE_OXIDE_EXPECTED_GIT_SHA — the manifest gitSha gate is fatal there",
    )
  }
  return { manifestUrl, version, expectedGitSha }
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
    throw new Error(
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
 *
 * A packaged desktop build takes the injected value first, which is how its retarget setting
 * reaches a bundle that dials the enclave directly.
 */
function resolveEnclaveUrl(
  env: Record<string, string | undefined>,
  network: Network,
  runtime: RuntimeEndpoints,
): string {
  return (
    runtime.enclaveUrl ??
    env.VITE_ENCLAVE_URL ??
    (network === Network.SANDBOX ? "/svc/enclave" : "")
  )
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
  const apiKey = env.VITE_PREDICATE_API_KEY
  const verificationHash = env.VITE_PREDICATE_VERIFICATION_HASH
  const chain = env.VITE_PREDICATE_CHAIN
  if (!verificationHash) {
    if (network === Network.MAINNET) {
      throw new Error(
        "Mainnet requires L1 address screening — set VITE_PREDICATE_VERIFICATION_HASH and " +
          "VITE_PREDICATE_CHAIN (plus VITE_PREDICATE_API_KEY when no key-injecting proxy fronts the API)",
      )
    }
    if (apiKey) {
      throw new Error(
        "Partial Predicate config — VITE_PREDICATE_API_KEY is set without " +
          "VITE_PREDICATE_VERIFICATION_HASH",
      )
    }
    return undefined
  }
  if (!chain) {
    throw new Error(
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
 * Runtime endpoint overrides injected by a host page: the desktop launcher writes
 * `window.__ZKMONEY_ENDPOINTS__` into index.html ahead of the module scripts, so a
 * packaged desktop bundle can be repointed without a rebuild. Nothing injects the
 * global on the hosted deployment, so every value falls through to the baked env.
 * Only the keys named here are honored — an injected object cannot touch the RP ID
 * or any other config.
 */
export type RuntimeEndpoints = Partial<
  Pick<WebWalletConfig, "nodeUrl" | "l1RpcUrl" | "addressRegistryUrl" | "enclaveUrl">
>

const RUNTIME_ENDPOINT_KEYS = ["nodeUrl", "l1RpcUrl", "addressRegistryUrl", "enclaveUrl"] as const

function runtimeEndpoints(): RuntimeEndpoints {
  const raw = (globalThis as { __ZKMONEY_ENDPOINTS__?: unknown }).__ZKMONEY_ENDPOINTS__
  if (!raw || typeof raw !== "object") return {}
  const source = raw as Record<string, unknown>
  const picked: RuntimeEndpoints = {}
  for (const key of RUNTIME_ENDPOINT_KEYS) {
    const value = source[key]
    if (typeof value === "string" && value.length > 0) picked[key] = value
  }
  return picked
}

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function loadConfig(
  env: Record<string, string | undefined> = import.meta.env,
  runtime: RuntimeEndpoints = runtimeEndpoints(),
): WebWalletConfig {
  const rawNetwork = env.VITE_NETWORK ?? "sandbox"
  const network = NETWORKS[rawNetwork]
  if (network === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${rawNetwork}" (expected sandbox|testnet|mainnet)`)
  }
  // Mainnet has no localhost fallbacks: a missing pointer must fail the build/boot, never
  // silently resolve to a dev default (mirrors mobile's Release non-empty assertion).
  if (network === Network.MAINNET) {
    const missing = [
      !(runtime.nodeUrl ?? env.VITE_NODE_URL) && "VITE_NODE_URL",
      !(runtime.l1RpcUrl ?? env.VITE_L1_RPC_URL) && "VITE_L1_RPC_URL",
      !env.VITE_REGISTRY_URL && "VITE_REGISTRY_URL",
      !env.VITE_PASSKEY_RP_ID && "VITE_PASSKEY_RP_ID",
    ].filter((name): name is string => typeof name === "string")
    if (missing.length > 0) {
      throw new Error(`Mainnet build is missing ${missing.join(", ")}`)
    }
  }
  const registryUrl = env.VITE_REGISTRY_URL ?? "http://localhost:8082"
  const l1ChainId = l1ChainIdForNetwork(network)
  return {
    network,
    nodeUrl: runtime.nodeUrl ?? env.VITE_NODE_URL ?? "http://localhost:8080",
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    addressRegistryUrl:
      runtime.addressRegistryUrl ??
      env.VITE_ADDRESS_REGISTRY_URL ??
      `${registryUrl}/addresses/latest.json`,
    oxideProfile: resolveOxideProfile(env, network, registryUrl),
    l1ChainId,
    l1Chain: l1ChainFor(l1ChainId),
    // Production ships "auth.zk.money" (via related-origins); localhost for dev/e2e.
    rpId: env.VITE_PASSKEY_RP_ID ?? "localhost",
    rpName: env.VITE_PASSKEY_RP_NAME ?? "zk.money",
    l1RpcUrl: runtime.l1RpcUrl ?? env.VITE_L1_RPC_URL ?? "http://localhost:8545",
    // Whole fee-juice units (1 FJ = 1e18 wei).
    fpcRefuelThreshold: env.VITE_FPC_REFUEL_THRESHOLD
      ? BigInt(env.VITE_FPC_REFUEL_THRESHOLD) * 10n ** 18n
      : DEFAULT_FPC_REFUEL_THRESHOLD,
    // Same-origin dev-server proxy (vite.config.ts) — browsers refuse the raw
    // 5060 port (SIP, restricted).
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL ?? "/svc/account",
    campaignUrl: env.VITE_CAMPAIGN_URL ?? "",
    accountServiceTestMode: resolveAccountServiceTestMode(env, network),
    enclaveUrl: resolveEnclaveUrl(env, network, runtime),
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
    splitLinksEnabled: env.VITE_ENABLE_SPLIT_LINKS === "true",
    xmtpEnv: resolveXmtpEnv(env, network),
    googleClientId: env.VITE_GOOGLE_CLIENT_ID || undefined,
    predicate: resolvePredicateConfig(env, network),
  }
}

let cached: WebWalletConfig | undefined

/**
 * The process-wide config, resolved once. Every runtime consumer goes through
 * here — `loadConfig` stays pure for tests, and a future config service swaps
 * in behind this accessor without touching call sites.
 */
export function getConfig(): WebWalletConfig {
  return (cached ??= loadConfig())
}

/**
 * The L1 transport every browser-side public client shares — one seam for endpoint policy.
 * Same-tick requests coalesce into one JSON-RPC batch, so parallel reads cost one round trip.
 */
export function l1Transport(config: WebWalletConfig) {
  return http(config.l1RpcUrl, { timeout: 15_000, batch: true })
}
