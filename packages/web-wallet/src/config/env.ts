import { Network } from "@obsidion/sdk"
import { resolveWalletProfile, type WalletProfileBoot } from "@obsidion/config-service"
import {
  DEFAULT_FPC_REFUEL_THRESHOLD,
  GENERATIONS,
  l1ChainIdForNetwork,
  OXIDE_VERSION_ALLOWLIST,
  ZKJWT_VKEY_HASH,
} from "@obsidion/core/constants"
import type { ContractServiceOptions, OxideEnvProfile } from "@obsidion/core/types"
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
   * Skip the account-service attestation gate. Only valid against an
   * `IS_TEST_MODE=true` instance: the browser has no App Attest, so a client
   * without it cannot satisfy a live gate. Defaults ON only for sandbox —
   * every other network runs the real X-session credential unless the flag
   * is explicitly set, and mainnet refuses it outright.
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

function resolveXmtpEnv(env: Record<string, string | undefined>): WebWalletConfig["xmtpEnv"] {
  const raw = env.VITE_XMTP_ENV ?? "dev"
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
 * The oxide pointer, from `VITE_OXIDE_*` alone. Profile boot seeds these from the version's
 * pointer before `loadConfig` runs (`versionOxideEnv`); an explicitly-set var still wins.
 */
function resolveOxideProfile(
  env: Record<string, string | undefined>,
  network: Network,
): OxideEnvProfile {
  const manifestUrl = env.VITE_OXIDE_MANIFEST_URL
  const version = env.VITE_OXIDE_VERSION
  if (!manifestUrl || !version) {
    throw new Error(
      `No oxide manifest pointer for network "${network}" — set VITE_OXIDE_MANIFEST_URL ` +
        `and VITE_OXIDE_VERSION. Tag resolution, onboarding and the token address all read it.`,
    )
  }
  return {
    manifestUrl,
    version,
    expectedGitSha: env.VITE_OXIDE_EXPECTED_GIT_SHA || undefined,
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
 * Screening arms on the key+hash pair; the chain then becomes mandatory too. Committed env files
 * may carry `VITE_PREDICATE_CHAIN`/`_BASE_URL` alone (the credentials come from CI or
 * `.env.local`) — those are inert, not a misconfiguration. Predicate serves no CORS headers, so
 * the default base is the same-origin `/svc/predicate` proxy (vite dev/preview; the vercel.json
 * rewrite on a deployed slot — its destination is what picks the Predicate tier there).
 * `VITE_PREDICATE_BASE_URL` overrides for a direct dial.
 */
function resolvePredicateConfig(
  env: Record<string, string | undefined>,
  network: Network,
): PredicateScreeningConfig | undefined {
  const apiKey = env.VITE_PREDICATE_API_KEY
  const verificationHash = env.VITE_PREDICATE_VERIFICATION_HASH
  const chain = env.VITE_PREDICATE_CHAIN
  if (!apiKey && !verificationHash) {
    if (network === Network.MAINNET) {
      throw new Error(
        "Mainnet requires L1 address screening — set VITE_PREDICATE_API_KEY, " +
          "VITE_PREDICATE_VERIFICATION_HASH and VITE_PREDICATE_CHAIN",
      )
    }
    return undefined
  }
  if (!apiKey || !verificationHash || !chain) {
    throw new Error(
      "Partial Predicate config — VITE_PREDICATE_API_KEY, VITE_PREDICATE_VERIFICATION_HASH " +
        "and VITE_PREDICATE_CHAIN must all be set",
    )
  }
  return {
    apiKey,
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
export type RuntimeEndpoints = Partial<Pick<WebWalletConfig, "nodeUrl" | "l1RpcUrl" | "enclaveUrl">>

const RUNTIME_ENDPOINT_KEYS = ["nodeUrl", "l1RpcUrl", "enclaveUrl"] as const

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
export function resolveNetwork(env: Record<string, string | undefined>): Network {
  const rawNetwork = env.VITE_NETWORK ?? "sandbox"
  const network = NETWORKS[rawNetwork]
  if (network === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${rawNetwork}" (expected sandbox|testnet|mainnet)`)
  }
  return network
}

export function loadConfig(
  env: Record<string, string | undefined> = import.meta.env,
  runtime: RuntimeEndpoints = runtimeEndpoints(),
): WebWalletConfig {
  const network = resolveNetwork(env)
  const l1ChainId = l1ChainIdForNetwork(network)
  return {
    network,
    nodeUrl: runtime.nodeUrl ?? env.VITE_NODE_URL ?? "http://localhost:8080",
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    oxideProfile: resolveOxideProfile(env, network),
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
    accountServiceTestMode: resolveAccountServiceTestMode(env, network),
    enclaveUrl: resolveEnclaveUrl(env, network, runtime),
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
    xmtpEnv: resolveXmtpEnv(env),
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

/** Test injections; every default reads the build's own `import.meta.env`. */
export interface ResolveBootConfigInput {
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
  /** Host-injected endpoint overrides; defaults to reading the desktop launcher's global. */
  runtime?: RuntimeEndpoints
}

export interface WebBootConfig {
  config: WebWalletConfig
  /** Handed to ObsidionCoreProvider verbatim. */
  contractServiceOptions: ContractServiceOptions
  /** The version's zkJWT vkey hash differs from the bundled one. Reported at boot, never gating. */
  zkJwtVkeySkew: boolean
}

/**
 * Profile values fill the fields whose `VITE_*` override is unset: an explicitly-set var still
 * wins, the profile serves the normal case, and the built-in localhost defaults sit below both.
 * The analytics endpoint is deliberately not here — it is read from `import.meta.env` at module
 * scope, so a profile value could never reach it and merging one would only disagree with what
 * the bundle actually posts to.
 */
function mergeProfileConfig(
  env: Record<string, string | undefined>,
  base: WebWalletConfig,
  boot: WalletProfileBoot,
  runtime: RuntimeEndpoints,
): WebWalletConfig {
  // No pointer means no token, portal or tag resolution. The leaf maps one from every version, so
  // refuse rather than fall back to the baked profile and split oxide against the snapshot.
  const oxide = boot.snapshot.oxide
  if (!oxide) {
    const { profileId } = boot.profile
    throw new Error(`profile "${profileId}" version "${boot.versionId}" has no oxide pointer`)
  }
  // Build the effective pointer FIRST, then validate that exact object: validating the version and
  // then letting `VITE_OXIDE_*` replace every field it checked would gate nothing.
  const oxideProfile = {
    manifestUrl: env.VITE_OXIDE_MANIFEST_URL || oxide.manifestUrl,
    version: env.VITE_OXIDE_VERSION || oxide.version,
    expectedGitSha: env.VITE_OXIDE_EXPECTED_GIT_SHA || oxide.expectedGitSha,
  }
  assertPointerUsable(oxideProfile, boot, base.network)
  return {
    ...base,
    // A host-injected endpoint outranks both: the desktop launcher writes the user's saved
    // override into the page, and a profile value replacing it would make that setting inert.
    // `||`, not `??`: the deploy script writes every allow-listed key into .env.production even
    // when the operator left it unset, so an omitted var arrives as "" rather than undefined.
    nodeUrl: runtime.nodeUrl || env.VITE_NODE_URL || boot.nodeUrl,
    l1RpcUrl: runtime.l1RpcUrl || env.VITE_L1_RPC_URL || boot.version.l1RpcUrl,
    // The account service listens on a browser-restricted port in sandbox, which a document cannot
    // express: the schema demands an absolute URL and only the same-origin proxy is reachable. A
    // loopback origin therefore keeps whatever `loadConfig` resolved.
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL || accountServiceFrom(boot, base),
    xmtpEnv: env.VITE_XMTP_ENV ? base.xmtpEnv : boot.profile.shared.xmtpEnv,
    oxideProfile,
  }
}

/**
 * `loadConfig` demands an oxide pointer and no build bakes one, so it cannot run until the
 * version has supplied it. The version's pointer stands in, and an explicit `VITE_OXIDE_*` still
 * wins — the same precedence `mergeProfileConfig` then applies.
 */
function versionOxideEnv(
  env: Record<string, string | undefined>,
  boot: WalletProfileBoot,
): Record<string, string | undefined> {
  const oxide = boot.snapshot.oxide
  if (!oxide) return env
  return {
    ...env,
    VITE_OXIDE_MANIFEST_URL: env.VITE_OXIDE_MANIFEST_URL || oxide.manifestUrl,
    VITE_OXIDE_VERSION: env.VITE_OXIDE_VERSION || oxide.version,
  }
}

/**
 * The rollup this bundle's sdk speaks, where the compiled generation actually describes the target.
 * `GENERATIONS` is testnet-shaped — its canonical entry names a testnet rollup and node — so it
 * cannot answer for mainnet, whose own rollup differs. Undefined there rather than wrong: the
 * version is left ungated until generations become network-scoped, which the frozen-v4 mainnet
 * work needs
 * anyway. On every network it can answer for, a missing entry is a build defect, not a skip.
 */
function compiledRollupVersion(network: Network): string | undefined {
  if (network === Network.MAINNET) return undefined
  const canonical = GENERATIONS.find((g) => g.status === "canonical")
  if (!canonical) throw new Error("No canonical generation is compiled in — cannot verify a version.")
  return String(canonical.version)
}

const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/

function accountServiceFrom(boot: WalletProfileBoot, base: WebWalletConfig): string {
  const served = boot.version.accountServiceUrl
  // `|| "/svc/account"` because a deployed bundle's unset var arrives as "" and `loadConfig`
  // coalesces only on undefined — the proxy path is the default this is falling back to.
  return LOOPBACK.test(served) ? base.accountServiceUrl || "/svc/account" : served
}

/**
 * The version's pointer decides which oxide deployment every consumer reads, so it is held to the
 * same invariants the baked pointer is: a parity-verified stream, and no dev/sandbox manifest in a
 * release build. Mobile applies these in its boot gate; a served document must not be trusted more
 * here than there.
 */
function assertPointerUsable(
  oxide: OxideEnvProfile,
  boot: WalletProfileBoot,
  network: Network,
): void {
  if (network === Network.MAINNET && !oxide.expectedGitSha) {
    throw new Error(
      `profile "${boot.profile.profileId}" resolves a mainnet oxide pointer with no expectedGitSha` +
        " — the manifest gate would degrade to schema-only and accept a different deploy cut.",
    )
  }
  if (!OXIDE_VERSION_ALLOWLIST.includes(oxide.version)) {
    throw new Error(
      `profile "${boot.profile.profileId}" version "${boot.versionId}" pins oxide stream ` +
        `"${oxide.version}", which is not parity-verified (${OXIDE_VERSION_ALLOWLIST.join(", ")}) — ` +
        "its deployed bytecode would not match this build's class ids.",
    )
  }
  const ephemeralManifest =
    oxide.manifestUrl.includes("dev.json") || oxide.manifestUrl.includes("sandbox.json")
  if (network !== Network.SANDBOX && ephemeralManifest) {
    throw new Error(
      `profile "${boot.profile.profileId}" resolves the oxide manifest to ${oxide.manifestUrl} — ` +
        "a dev or local manifest must not serve a durable network.",
    )
  }
}

/**
 * The app's one boot path: `VITE_CONFIG_PROFILE_URL` names the config profile that supplies the
 * endpoints and the contract snapshot, and a build without it does not boot.
 * `VITE_CONFIG_EXPECTED_PROFILE_ID` is inert alone, but a URL without it is a fatal
 * misconfiguration rather than a fallback.
 *
 * Seeds `getConfig()` before returning: onboarding, the L1 clients and XMTP all read it
 * synchronously and no provider option reaches them.
 */
export async function resolveBootConfig(
  input: ResolveBootConfigInput = {},
): Promise<WebBootConfig> {
  const env = input.env ?? import.meta.env

  const profileUrl = env.VITE_CONFIG_PROFILE_URL
  if (!profileUrl) {
    throw new Error(
      "VITE_CONFIG_PROFILE_URL is not set — the wallet boots from a config profile and has no " +
        "other address source.",
    )
  }

  // Read the network without building the whole config: `loadConfig` needs the oxide pointer the
  // version supplies.
  const network = resolveNetwork(env)

  const boot: WalletProfileBoot = await resolveWalletProfile({
    profileUrl,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID,
    network,
    expectedZkJwtVkeyHash: ZKJWT_VKEY_HASH,
    expectedRollupVersion: compiledRollupVersion(network),
    fetchImpl: input.fetchImpl,
    now: input.now,
  })

  if (boot.zkJwtVkeySkew) {
    console.error(
      `[bootConfig] zkJWT vkey skew: profile "${boot.profile.profileId}" serves ` +
        `${boot.version.vkeys?.zkJwtVkeyHash}, this build bundles ${ZKJWT_VKEY_HASH}`,
    )
  }

  const runtime = input.runtime ?? runtimeEndpoints()
  const config = loadConfig(versionOxideEnv(env, boot), runtime)
  const merged = mergeProfileConfig(env, config, boot, runtime)
  return seed({
    config: merged,
    contractServiceOptions: {
      useHardcodedArtifact: true,
      source: "profile",
      config: boot.snapshot,
      // The same pointer `getConfig()` now serves, so ContractService and every other oxide
      // consumer read one value.
      oxideEnvProfile: merged.oxideProfile,
    },
    zkJwtVkeySkew: boot.zkJwtVkeySkew,
  })
}

function seed(boot: WebBootConfig): WebBootConfig {
  cached = boot.config
  return boot
}

/**
 * The L1 transport every browser-side public client shares — one seam for endpoint policy.
 * Same-tick requests coalesce into one JSON-RPC batch, so parallel reads cost one round trip.
 */
export function l1Transport(config: WebWalletConfig) {
  return http(config.l1RpcUrl, { timeout: 15_000, batch: true })
}
