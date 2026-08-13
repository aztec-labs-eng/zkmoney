import { Network } from "@obsidion/sdk"
import {
  ProfileNetworkMismatchError,
  resolveWalletProfile,
  type WalletProfileBoot,
} from "@obsidion/config-service"
import {
  GENERATIONS,
  l1ChainIdForNetwork,
  OXIDE_ENV_PROFILES,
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
  /** address-registry base URL — `/addresses/*` and, on sandbox, `/oxide/sandbox.json`. */
  registryUrl: string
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
  return {
    manifestUrl,
    version,
    expectedGitSha: env.VITE_OXIDE_EXPECTED_GIT_SHA || baked?.expectedGitSha,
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
export type RuntimeEndpoints = Partial<
  Pick<WebWalletConfig, "nodeUrl" | "l1RpcUrl" | "addressRegistryUrl">
>

const RUNTIME_ENDPOINT_KEYS = ["nodeUrl", "l1RpcUrl", "addressRegistryUrl"] as const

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
  const registryUrl = env.VITE_REGISTRY_URL ?? "http://localhost:8082"
  const l1ChainId = l1ChainIdForNetwork(network)
  return {
    network,
    nodeUrl: runtime.nodeUrl ?? env.VITE_NODE_URL ?? "http://localhost:8080",
    registryUrl,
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
    // Same-origin dev-server proxy (vite.config.ts) — browsers refuse the raw
    // 5060 port (SIP, restricted).
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL ?? "/svc/account",
    accountServiceTestMode: resolveAccountServiceTestMode(env, network),
    // Same-origin proxy (vite.config.ts) to the enclave.
    enclaveUrl: env.VITE_ENCLAVE_URL ?? "/svc/enclave",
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
}

export interface WebBootConfig {
  config: WebWalletConfig
  /** Handed to ObsidionCoreProvider verbatim. */
  contractServiceOptions: ContractServiceOptions
  /** The version's zkJWT vkey hash differs from the bundled one. Reported at boot, never gating. */
  zkJwtVkeySkew: boolean
}

function registryBoot(config: WebWalletConfig): WebBootConfig {
  return {
    config,
    contractServiceOptions: {
      useHardcodedArtifact: true,
      addressRegistryURL: config.addressRegistryUrl,
      oxideEnvProfile: config.oxideProfile,
    },
    zkJwtVkeySkew: false,
  }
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
    // `||`, not `??`: the deploy script writes every allow-listed key into .env.production even
    // when the operator left it unset, so an omitted var arrives as "" rather than undefined.
    nodeUrl: env.VITE_NODE_URL || boot.nodeUrl,
    l1RpcUrl: env.VITE_L1_RPC_URL || boot.version.l1RpcUrl,
    // The account service listens on a browser-restricted port in sandbox, which a document cannot
    // express: the schema demands an absolute URL and only the same-origin proxy is reachable. A
    // loopback origin therefore keeps whatever `loadConfig` resolved.
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL || accountServiceFrom(boot, base),
    xmtpEnv: env.VITE_XMTP_ENV ? base.xmtpEnv : boot.profile.shared.xmtpEnv,
    oxideProfile,
  }
}

/**
 * `loadConfig` demands an oxide pointer and only testnet bakes one, so a mainnet profile build
 * would throw before the document it needs could supply it. The version's pointer stands in, and an
 * explicit `VITE_OXIDE_*` still wins — the same precedence `mergeProfileConfig` then applies.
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
 * The app's one boot path, and the mode switch: `VITE_CONFIG_PROFILE_URL` set means the config
 * profile supplies the endpoints and the contract snapshot, unset means the address-registry boot.
 * The URL is the mode switch and unsetting it is the whole revert: `VITE_CONFIG_EXPECTED_PROFILE_ID`
 * is inert alone, but a URL without it is a fatal misconfiguration rather than a fallback.
 *
 * Seeds `getConfig()` before returning: onboarding, the L1 clients and XMTP all read it
 * synchronously and no provider option reaches them.
 *
 * Only a profile for another network degrades to the registry path — a build pointed at a profile
 * it cannot resolve must fail loudly instead of running on defaults nobody chose.
 */
/**
 * The registry boot, resolved synchronously — it reads env and nothing else. Returns undefined when
 * a profile URL is set, which is the only case that needs the async path. This is what keeps the
 * unset bridge byte-identical down to the render sequence: no gate, no splash frame, and a config
 * throw still propagates to the root error boundary as it always did.
 */
export function resolveRegistryBootConfig(
  env: Record<string, string | undefined> = import.meta.env,
): WebBootConfig | undefined {
  if (env.VITE_CONFIG_PROFILE_URL) return undefined
  return seed(registryBoot(loadConfig(env)))
}

export async function resolveBootConfig(
  input: ResolveBootConfigInput = {},
): Promise<WebBootConfig> {
  const env = input.env ?? import.meta.env

  const profileUrl = env.VITE_CONFIG_PROFILE_URL
  if (!profileUrl) return seed(registryBoot(loadConfig(env)))

  // Read the network without building the whole config: mainnet bakes no oxide pointer, so
  // `loadConfig` cannot run until the version has supplied one.
  const network = resolveNetwork(env)

  let boot: WalletProfileBoot
  try {
    boot = await resolveWalletProfile({
      profileUrl,
      expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID,
      network,
      expectedZkJwtVkeyHash: ZKJWT_VKEY_HASH,
      expectedRollupVersion: compiledRollupVersion(network),
      fetchImpl: input.fetchImpl,
      now: input.now,
    })
  } catch (e) {
    if (!(e instanceof ProfileNetworkMismatchError)) throw e
    console.warn(`[bootConfig] ${e.message} — booting from the address registry instead`)
    // Strict on purpose: a build with nothing baked to fall back to must say so, not boot blank.
    return seed(registryBoot(loadConfig(env)))
  }

  if (boot.zkJwtVkeySkew) {
    console.error(
      `[bootConfig] zkJWT vkey skew: profile "${boot.profile.profileId}" serves ` +
        `${boot.version.vkeys?.zkJwtVkeyHash}, this build bundles ${ZKJWT_VKEY_HASH}`,
    )
  }

  const config = loadConfig(versionOxideEnv(env, boot))
  const merged = mergeProfileConfig(env, config, boot)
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
