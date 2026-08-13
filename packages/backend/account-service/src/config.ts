/**
 * account-service configuration.
 *
 * Env names follow oxide's `@oxide/account-service` reference for the contract /
 * key vars, plus the generic operational knobs the plan §6 specifies.
 *
 * `ENABLED_SERVICES` gates which sub-services mount (plan D3): "domain" for the
 * standalone a2 path, "domain,paymaster,bundler" for the full gasless a1 path.
 *
 * The paymaster + bundler run in one of two modes, switched at boot on
 * `OXIDE_ACCOUNT_PIMLICO_API_KEY`: Pimlico's hosted verifying paymaster + bundler
 * (production), or a self-hosted dev mode against our own OxidePaymaster + a
 * raw-key bundler EOA (anvil/sandbox only).
 */

import { SERVICE_PORTS } from "@obsidion/core/constants"
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { Address, Hex } from "viem"

import type { PimlicoConfig } from "./pimlico_client.js"
import { SPONSOR_DEADLINE_MS, SETTLE_WRITE_DEADLINE_MS } from "./services/paymaster/router.js"
import { SETTLE_RETRY_BUDGET_MS } from "./services/paymaster/settleRetry.js"

export type SubService = "domain" | "paymaster" | "bundler" | "xauth"

/**
 * Which credentials the gate accepts. iOS carries App Attest; a browser cannot, so a web-serving
 * tier adds "x-session". Both may run at once — the gate picks per request on the material present,
 * and each resolves its own subject, so enabling one never weakens the other.
 */
export type AcceptedCredential = "app-attest" | "x-session"

export interface XAuthConfig {
  clientId: string
  clientSecret: string
  /** Must match the callback registered on the X app exactly, or the code exchange is refused. */
  redirectUri: string
  /** Session lifetime: long enough for one onboarding burst plus a retry, not for persistence. */
  sessionTtlSeconds: number
  handshakeTtlSeconds: number
  /** Minimum X account age to mint a session — what makes the Sybil anchor cost something. 0 disables. */
  minAccountAgeDays: number
}

export interface AccountServiceConfig {
  port: number
  enabledServices: SubService[]
  /** Skip App-Attest verification + rate limits (local harness / CI). */
  IS_TEST_MODE: boolean
  /** Emergency kill-switch (plan §4.7): every mutating handler 503s, no restart. */
  freeze: boolean

  /** L1 chain the Registry / OxideAccounts live on (EIP-712 domain chainId). */
  chainId: bigint
  /** Deployed Registry address (EIP-712 verifyingContract for NameClaim). */
  registry: Address

  /**
   * domainOwner signer material. Exactly one of privateKey / kmsKeyArn when
   * "domain" is enabled. Raw key is dev/IS_TEST_MODE only (plan D7/§4.7).
   */
  domainOwnerPrivateKey?: Hex
  domainOwnerKmsKeyArn?: string

  /** NameClaim validity window (deadline = now + this). Reference default 3600. */
  domainValidityWindowSeconds: number

  /** Reservation lease (plan U5): re-drive allowed once a reserved row's lease lapses. */
  reservationLeaseSeconds: number
  /** Max reserve attempts per (device, name) before giving up (plan U5). */
  maxClaimAttempts: number

  /**
   * Sponsored ops one verified subject may take per rolling window — the Sybil bound Pimlico
   * cannot provide, since its per-user cap keys on the rotatable smart-account address. 0
   * disables the ledger and is refused on a deployed tier without ALLOW_QUOTA_DISABLED=true.
   */
  sponsorshipQuotaMax: number
  sponsorshipQuotaWindowSeconds: number

  /**
   * Keys limiter counters so client identifiers are never stored in the clear. Must be the SAME
   * value on every replica — a per-process secret would make each one count the same client
   * separately, which is the bug the shared store exists to fix.
   */
  rateLimitPepper: string

  // ── a1 gasless stack (paymaster + bundler) — required only when enabled ──
  /** L1 JSON-RPC endpoint (userOpHash computation + the self-mode clients). */
  l1RpcUrl?: string
  /** Deployed OxideAccountFactory — a deploying op's initCode must target it. */
  factory?: Address
  /** Pimlico bundler + verifying paymaster; present iff OXIDE_ACCOUNT_PIMLICO_API_KEY is set. */
  pimlico?: PimlicoConfig

  // ── self mode (anvil/sandbox dev only; ignored when `pimlico` is set) ──
  /** Deployed OxidePaymaster the self-mode sponsor signs for. */
  paymaster?: Address
  /** Raw dev keys: the sponsorship signer and the handleOps bundler EOA. */
  paymasterSignerPrivateKey?: Hex
  bundlerPrivateKey?: Hex
  /** Sponsorship validity window (validUntil = now + this). */
  paymasterValidityWindowSeconds: number
  /** Server-set paymaster verification/postOp gas (not caller-controlled). */
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint

  /** Credentials the gate accepts. Defaults to App Attest only. */
  acceptedCredentials: AcceptedCredential[]
  /** X sign-in config; required when "xauth" is enabled or "x-session" is accepted. */
  xAuth?: XAuthConfig
  /**
   * Wire ENS domain (`oxidestaging.eth` staging, `zk.money` mainnet) for the x-session name
   * binding. Required with "xauth": session mint stores a digest of the handle's nameHash over it.
   */
  ensDomain?: string
}

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required`)
  return v
}

function parseAcceptedCredentials(raw: string | undefined): AcceptedCredential[] {
  const valid: AcceptedCredential[] = ["app-attest", "x-session"]
  // Defaults to App Attest alone: a tier has to opt in to the browser credential, so adding this
  // never loosens an existing deployment.
  const list = (raw ?? "app-attest")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as AcceptedCredential[]
  for (const c of list) {
    if (!valid.includes(c))
      throw new Error(`OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS: unknown credential "${c}"`)
  }
  if (list.length === 0)
    throw new Error("OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS must name at least one credential")
  return list
}

function parseEnabledServices(raw: string | undefined): SubService[] {
  const valid: SubService[] = ["domain", "paymaster", "bundler", "xauth"]
  const list = (raw ?? "domain")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as SubService[]
  for (const s of list) {
    if (!valid.includes(s)) throw new Error(`ENABLED_SERVICES: unknown sub-service "${s}"`)
  }
  return list.length ? list : ["domain"]
}

function requireAddress(name: string, v: string | undefined): Address {
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v) || isAllZeroHex(v)) {
    throw new Error(`${name} must be a non-zero 0x-prefixed 20-byte address (got "${v ?? ""}")`)
  }
  return v as Address
}

/**
 * Operator keys are root keys (§4.7) — a raw private key in the environment is
 * dev/test-only. Production uses a KMS arn (domain) or Pimlico (paymaster/bundler);
 * an explicit ALLOW_RAW_KEYS=true is the only non-test escape hatch (dev/anvil).
 */
function assertRawKeyAllowed(
  envName: string,
  privateKey: Hex | undefined,
  isTestMode: boolean,
): void {
  if (privateKey && !isTestMode && process.env.ALLOW_RAW_KEYS !== "true") {
    throw new Error(
      `refusing a raw ${envName} outside IS_TEST_MODE — use a KMS key arn (plan §4.7), or set ` +
        `ALLOW_RAW_KEYS=true for an explicit local override`,
    )
  }
}

/** Exactly one of a privateKey / kmsKeyArn pair must be set for an enabled signer. */
function assertExactlyOneKey(
  label: string,
  privateKey: Hex | undefined,
  kmsKeyArn: string | undefined,
): void {
  if (!!privateKey === !!kmsKeyArn) {
    throw new Error(`exactly one of ${label} private key or KMS key arn must be set`)
  }
}

/** Chains on which IS_TEST_MODE may run without an explicit override — local anvil/sandbox only. */
const DEV_CHAIN_IDS = new Set<bigint>([31337n])

/** A positive integer, or a loud failure — a NaN or negative budget must never read as "unlimited". */
function requirePositiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`)
  }
  return value
}

/** Same, but 0 is meaningful (it disables the quota) — still no NaN, still no negatives. */
function requireNonNegativeInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer (got "${raw}")`)
  }
  return value
}

/**
 * How long after its grant a slot may still be receiving settle writes: the sponsor wait, the
 * inline settle attempt, then the background retries.
 */
export const SETTLE_SAFETY_BOUND_MS =
  SPONSOR_DEADLINE_MS + SETTLE_WRITE_DEADLINE_MS + SETTLE_RETRY_BUDGET_MS

/**
 * A quota window shorter than that bound lets a slot age out while its own settle is still in
 * flight — `claimSlot` sends an out-of-window row down the fresh-slot path, whose upsert clears
 * `sponsored_at`, so the late write would stamp a row that is no longer the one it paid for.
 */
function assertQuotaWindowOutlastsSettle(windowSeconds: number): void {
  if (windowSeconds * 1_000 > SETTLE_SAFETY_BOUND_MS) return
  throw new Error(
    `ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS=${windowSeconds} is below the ` +
      `${SETTLE_SAFETY_BOUND_MS}ms a sponsorship can still be settling — a slot could age out ` +
      `mid-settle and be re-admitted uncounted.`,
  )
}

/**
 * Disabling the sponsorship quota removes the only Sybil bound on sponsored spend, so it gets
 * the same treatment as the other bypasses (ALLOW_RAW_KEYS, ALLOW_TEST_MODE): fine on a local
 * dev chain, refused on anything deployed without a deliberate override.
 */
function assertQuotaDisableAllowed(chainId: bigint, isTestMode: boolean): void {
  if (isTestMode) return
  if (process.env.ALLOW_QUOTA_DISABLED === "true") return
  const nodeEnv = process.env.NODE_ENV
  const deployedTier = !!nodeEnv && nodeEnv !== "test" && nodeEnv !== "development"
  if (!DEV_CHAIN_IDS.has(chainId) || deployedTier) {
    const reason = !DEV_CHAIN_IDS.has(chainId) ? `chainId ${chainId}` : `NODE_ENV=${nodeEnv}`
    throw new Error(
      `refusing ACCOUNT_SPONSORSHIP_QUOTA_MAX=0 on ${reason} — it removes the per-subject Sybil ` +
        `bound on sponsored spend. Set ALLOW_QUOTA_DISABLED=true for a deliberate override.`,
    )
  }
}

/**
 * IS_TEST_MODE makes the App-Attest gate a pass-through and disables rate limits —
 * a local/CI affordance. On any real deployment that's a full auth bypass on a
 * funded service, so this is fail-closed via an allowlist (not a public-chain
 * denylist, which silently permits unlisted public chains): permit it only on a
 * recognized local dev chain (anvil/sandbox 31337) AND with a non-deployed
 * NODE_ENV (unset/test/development); refuse on every other chain or any deployed
 * tier unless an explicit ALLOW_TEST_MODE=true override is set (mirrors the
 * raw-key escape hatch above).
 */
function assertTestModeAllowed(chainId: bigint, isTestMode: boolean, chainIdIsExplicit: boolean): void {
  if (!isTestMode) return
  if (process.env.ALLOW_TEST_MODE === "true") return
  // The dev-chain allowlist is only fail-closed when chainId is EXPLICIT: OXIDE_ACCOUNT_CHAIN_ID
  // defaults to 31337 (the sole allowlisted dev chain), so an operator who sets IS_TEST_MODE=true
  // but forgets chainId would silently satisfy the allowlist and run the App-Attest bypass on a
  // funded service. Require it explicitly under test mode — a profile-supplied chain id is just as
  // explicit as the env var, so the check is on the source, not on process.env.
  if (!chainIdIsExplicit) {
    throw new Error(
      "refusing IS_TEST_MODE=true with OXIDE_ACCOUNT_CHAIN_ID unset and no config profile — it " +
        "defaults to the dev chain (31337) and would silently satisfy the test-mode allowlist, " +
        "bypassing App-Attest. Set OXIDE_ACCOUNT_CHAIN_ID explicitly, supply a config profile, or " +
        "set ALLOW_TEST_MODE=true to override.",
    )
  }
  const nodeEnv = process.env.NODE_ENV
  const deployedTier = !!nodeEnv && nodeEnv !== "test" && nodeEnv !== "development"
  if (!DEV_CHAIN_IDS.has(chainId) || deployedTier) {
    const reason = !DEV_CHAIN_IDS.has(chainId) ? `chainId ${chainId}` : `NODE_ENV=${nodeEnv}`
    const allowed = [...DEV_CHAIN_IDS].map((c) => c.toString()).join(", ")
    throw new Error(
      `refusing IS_TEST_MODE=true on ${reason} — it disables App-Attest + rate limits (a full auth ` +
        `bypass). IS_TEST_MODE is allowed only on a local dev chain (${allowed}) with NODE_ENV ` +
        `unset/test/development; set ALLOW_TEST_MODE=true for a deliberate override.`,
    )
  }
}

/**
 * The five values a config profile supplies. Present = profile mode, which is selected by
 * CONFIG_PROFILE_URL being set (see app.ts). Four of the matching env vars are then IGNORED, not
 * merged: a half-profile half-env config is exactly the ambiguity profile mode exists to delete.
 * `OXIDE_ACCOUNT_L1_RPC_URL` is the deliberate exception and still wins — see the note at its read
 * site; a keyed endpoint is a credential a public document cannot carry.
 */
export interface ProfileSuppliedConfig {
  chainId: bigint
  l1RpcUrl: string
  registry: Address
  factory: Address
  ensDomain: string
}

export function loadConfig(profile?: ProfileSuppliedConfig): AccountServiceConfig {
  const enabledServices = parseEnabledServices(process.env.ENABLED_SERVICES)
  const acceptedCredentials = parseAcceptedCredentials(
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS,
  )
  const IS_TEST_MODE = process.env.IS_TEST_MODE === "true"
  const chainId = profile?.chainId ?? BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "31337")
  assertTestModeAllowed(chainId, IS_TEST_MODE, !!profile || !!process.env.OXIDE_ACCOUNT_CHAIN_ID)

  const sponsorshipQuotaMax = requireNonNegativeInt(
    "ACCOUNT_SPONSORSHIP_QUOTA_MAX",
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX,
    5,
  )
  if (sponsorshipQuotaMax === 0) assertQuotaDisableAllowed(chainId, IS_TEST_MODE)

  const sponsorshipQuotaWindowSeconds = requirePositiveInt(
    "ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS",
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS,
    86_400,
  )
  // Only meaningful where the ledger actually decides something: a disabled quota or a tier with no
  // paymaster never reads this window, and failing boot over it would be a refusal about nothing.
  if (enabledServices.includes("paymaster") && sponsorshipQuotaMax > 0) {
    assertQuotaWindowOutlastsSettle(sponsorshipQuotaWindowSeconds)
  }

  // X sign-in. Fail closed both ways: minting sessions nobody accepts is dead weight, and accepting
  // a credential we cannot mint locks browsers out with a 401 that looks like a client bug.
  const wantsXAuth = enabledServices.includes("xauth")
  const acceptsXSession = acceptedCredentials.includes("x-session")
  let xAuth: XAuthConfig | undefined
  if (wantsXAuth || acceptsXSession) {
    if (wantsXAuth !== acceptsXSession) {
      throw new Error(
        'ENABLED_SERVICES "xauth" and OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS "x-session" must be set together — ' +
          "the first mints the session, the second is what accepts it",
      )
    }
    xAuth = {
      clientId: requireEnv("OXIDE_ACCOUNT_X_CLIENT_ID"),
      clientSecret: requireEnv("OXIDE_ACCOUNT_X_CLIENT_SECRET"),
      redirectUri: requireEnv("OXIDE_ACCOUNT_X_REDIRECT_URI"),
      sessionTtlSeconds: parseInt(process.env.OXIDE_ACCOUNT_X_SESSION_TTL_SECONDS ?? "900", 10),
      handshakeTtlSeconds: parseInt(process.env.OXIDE_ACCOUNT_X_HANDSHAKE_TTL_SECONDS ?? "600", 10),
      // Defaults ON: the account-age floor is the price on the Sybil anchor, so a tier must opt
      // OUT (0) rather than remember to opt in.
      minAccountAgeDays: requireNonNegativeInt(
        "OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS",
        process.env.OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS,
        365,
      ),
    }
  }

  // Minting a session stores a digest of the handle's nameHash over this domain, so the binding
  // needs it at session creation, not just at /domain/sign. Fail closed at boot: without it,
  // /domain/sign would sign any name for any signed-in X account.
  const ensDomain = profile?.ensDomain ?? (process.env.OXIDE_ACCOUNT_ENS_DOMAIN?.trim() || undefined)
  if (wantsXAuth && !ensDomain) {
    throw new Error(
      'OXIDE_ACCOUNT_ENS_DOMAIN is required with "xauth" — a session binds its X sign-in to ' +
        "namehash(<handle>.<ensDomain>) at mint, and /domain/sign refuses any other name",
    )
  }

  const domainOwnerPrivateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY as
    | Hex
    | undefined
  const domainOwnerKmsKeyArn = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN
  if (enabledServices.includes("domain")) {
    assertExactlyOneKey("OXIDE_ACCOUNT_DOMAIN_OWNER", domainOwnerPrivateKey, domainOwnerKmsKeyArn)
    assertRawKeyAllowed(
      "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
      domainOwnerPrivateKey,
      IS_TEST_MODE,
    )
  }

  const wantsA1 = enabledServices.includes("paymaster") || enabledServices.includes("bundler")

  // Pimlico mode: present iff the API key is set — the boot-time switch away from self mode.
  const pimlicoApiKey = process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY
  const pimlico: PimlicoConfig | undefined = pimlicoApiKey
    ? {
        url: `https://api.pimlico.io/v2/${chainId}/rpc?apikey=${pimlicoApiKey}`,
        sponsorshipPolicyId: process.env.OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID || undefined,
      }
    : undefined

  const bundlerPrivateKey = process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY as Hex | undefined
  const paymasterSignerPrivateKey = process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY as
    | Hex
    | undefined

  // The ONE value the env wins over the profile on, and the exception is load-bearing: a keyed RPC
  // endpoint is a credential, which is why it is an SSM SecureString. A profile is served publicly,
  // so it structurally cannot carry one — its `l1RpcUrl` is a public node by necessity. Letting the
  // document win would silently move a funded operator off its paid provider onto a shared node on
  // the first profile-mode boot. Profile value is the fallback for tiers that set no endpoint.
  const l1RpcUrl = process.env.OXIDE_ACCOUNT_L1_RPC_URL ?? profile?.l1RpcUrl
  let factory: Address | undefined = profile?.factory
  let paymaster: Address | undefined

  if (wantsA1) {
    if (!l1RpcUrl)
      throw new Error(
        "OXIDE_ACCOUNT_L1_RPC_URL is required when 'paymaster' or 'bundler' is enabled",
      )
    factory ??= requireAddress("OXIDE_ACCOUNT_FACTORY", process.env.OXIDE_ACCOUNT_FACTORY)
    if (!pimlico) {
      // Self mode is a dev affordance — raw keys only, guarded like every other raw key.
      if (enabledServices.includes("paymaster")) {
        paymaster = requireAddress("OXIDE_ACCOUNT_PAYMASTER", process.env.OXIDE_ACCOUNT_PAYMASTER)
        if (!paymasterSignerPrivateKey) {
          throw new Error(
            "self-mode paymaster requires OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY " +
              "(or set OXIDE_ACCOUNT_PIMLICO_API_KEY for Pimlico mode)",
          )
        }
        assertRawKeyAllowed(
          "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
          paymasterSignerPrivateKey,
          IS_TEST_MODE,
        )
      }
      if (enabledServices.includes("bundler")) {
        if (!bundlerPrivateKey) {
          throw new Error(
            "self-mode bundler requires OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY " +
              "(or set OXIDE_ACCOUNT_PIMLICO_API_KEY for Pimlico mode)",
          )
        }
        assertRawKeyAllowed("OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY", bundlerPrivateKey, IS_TEST_MODE)
      }
    }
  }

  return {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.accountService,
    enabledServices,
    IS_TEST_MODE,
    freeze: process.env.FREEZE === "true",
    chainId,
    registry:
      profile?.registry ??
      requireAddress("OXIDE_ACCOUNT_REGISTRY", process.env.OXIDE_ACCOUNT_REGISTRY),
    domainOwnerPrivateKey,
    domainOwnerKmsKeyArn,
    domainValidityWindowSeconds: parseInt(
      process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS ?? "3600",
      10,
    ),
    reservationLeaseSeconds: parseInt(process.env.ACCOUNT_RESERVATION_LEASE_SECONDS ?? "120", 10),
    maxClaimAttempts: parseInt(process.env.ACCOUNT_MAX_CLAIM_ATTEMPTS ?? "5", 10),
    sponsorshipQuotaMax,
    // No default: a shared constant would be no secret at all, and a per-process random value
    // would silently un-share the counters. Only needed outside test mode, where the limiters
    // are pass-throughs and the store is never constructed.
    rateLimitPepper: IS_TEST_MODE ? "" : requireEnv("ACCOUNT_RATE_LIMIT_PEPPER"),
    sponsorshipQuotaWindowSeconds,
    l1RpcUrl,
    factory,
    pimlico,
    paymaster,
    paymasterSignerPrivateKey,
    bundlerPrivateKey,
    paymasterValidityWindowSeconds: parseInt(
      process.env.OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS ?? "3600",
      10,
    ),
    paymasterVerificationGasLimit: BigInt(
      process.env.OXIDE_ACCOUNT_PAYMASTER_VERIFICATION_GAS_LIMIT ?? "100000",
    ),
    paymasterPostOpGasLimit: BigInt(
      process.env.OXIDE_ACCOUNT_PAYMASTER_POSTOP_GAS_LIMIT ?? "50000",
    ),
    acceptedCredentials,
    xAuth,
    ensDomain,
  }
}
