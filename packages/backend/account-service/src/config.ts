/**
 * account-service configuration.
 *
 * Env names follow oxide's `@oxide/account-service` reference (re-grounded
 * 2026-06-29 against the sibling checkout, commit 88c223b) for the contract /
 * key vars, plus the generic operational knobs the plan §6 specifies.
 *
 * `ENABLED_SERVICES` gates which sub-services mount (plan D3): "domain" for the
 * standalone a2 path, "domain,paymaster,bundler" for the full gasless a1 path.
 */

import { L1_CHAIN_ID, SERVICE_PORTS } from "@obsidion/core/constants"
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { Address, Hex } from "viem"

export type SubService = "domain" | "paymaster" | "bundler" | "xauth"

/**
 * 10 gwei — about $19 of L1 gas per onboarding at ~825k gas and ETH ≈ $1900, which is the point
 * where sponsoring a signup stops being worth it. Size it against multi-day base-fee percentiles at
 * cutover: too low and onboarding is paused most of the day, too high and it never binds.
 */
const MAINNET_MAX_BASE_FEE_WEI = "10000000000"

/**
 * Which credentials the gate accepts. iOS carries App Attest; a browser cannot, so a web-serving
 * tier adds "x-session". Both may run at once — the gate picks per request on the material present,
 * and each resolves its own subject, so enabling one never weakens the other.
 */
export type AcceptedCredential = "app-attest" | "x-session"

/** Per-op Tier-A ceilings on the client-controlled packed gas fields (plan §4.3). */
export interface GasCaps {
  maxVerificationGasLimit: bigint
  maxCallGasLimit: bigint
  maxPreVerificationGas: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

/**
 * Competitive-fee floors. The L1-tx floor prices the bundler EOA's own transactions (viem's
 * auto-estimate tips near zero, which is what let the 07-11 spike strand onboarding txs for
 * minutes); the userOp floor is what /bundler/info advertises and the sponsor enforces so the
 * paymaster deposit — not the bundler EOA — bears the sponsored cost. userOp floor defaults
 * equal the fielded client's buildUserOp defaults; raise them per deployment only once fielded
 * clients read the advertised floor.
 */
export interface FeeFloors {
  /** Minimum priority fee on bundler L1 txs (clamped to gasCaps.maxPriorityFeePerGas). */
  tipFloorWei: bigint
  /** maxFee = baseFee × this / 100 + tip, capped by gasCaps.maxFeePerGas. */
  baseFeeMultiplierPct: bigint
  /** Minimum userOp.gasFees the sponsor accepts (advertised on /bundler/info). */
  userOpTipFloorWei: bigint
  userOpMaxFeeFloorWei: bigint
}

/**
 * Per-deployment cost ceiling on sponsored onboarding. Above `maxBaseFeeWei` the service takes on no
 * new sponsorship spend and the driver holds; zero disables the gate. Defaults to a real value on
 * mainnet only — the ceiling exists to bound real money, and a spam-driven testnet base fee says
 * nothing about that.
 */
export interface GasGateConfig {
  maxBaseFeeWei: bigint
  retryAfterSec: number
}

/**
 * Operator funding monitor (plan §4.4, U7). Watches the two liveness-SPOF balances
 * (paymaster EntryPoint deposit + bundler EOA) and alarms on breach. Thresholds are
 * expressed as multiples of `perOpMaxCostWei` (how many more ops the float covers).
 * Auto-topup defaults OFF — a leaked signer + auto-topup would amplify the loss to
 * `float + dailyTopUpCap`, so the default deployment is alarm-only.
 */
export interface XAuthConfig {
  clientId: string
  clientSecret: string
  /** Must match the callback registered on the X app exactly, or the code exchange is refused. */
  redirectUri: string
  /** Session lifetime: long enough for one onboarding burst plus a retry, not for persistence. */
  sessionTtlSeconds: number
  handshakeTtlSeconds: number
}

export interface FundingConfig {
  enabled: boolean
  pollIntervalMs: number
  warnOps: number
  pageOps: number
  criticalOps: number
  autoTopUp: boolean
  /** When auto-topup is on, refill back to this many ops of headroom. */
  topUpToOps: number
  /** Max wei the monitor may top up per UTC day (sized as max-tolerable-daily-loss). */
  dailyTopUpCapWei: bigint
}

export interface AccountServiceConfig {
  port: number
  enabledServices: SubService[]
  /** Skip App-Attest verification + rate limits (local harness / CI). */
  IS_TEST_MODE: boolean
  /** Emergency kill-switch (plan §4.7): every mutating handler 503s, no restart. */
  freeze: boolean
  /**
   * Honor `wait:false` on bundler routes. Off (the default) treats every request as legacy
   * sync — production stays off until the driving server (Phase B) exists, because without it
   * an app killed after signing strands its bundle and unmined deploys have no cross-process
   * dedupe.
   */
  asyncEnabled: boolean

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

  /**
   * NameClaim validity window (deadline = now + this). Must outlive the sponsorship window by
   * GRANT_DEADLINE_MARGIN_SECONDS: the Registry checks the deadline at execution time, and an
   * execution-phase revert still charges the paymaster — a grant that outlives its op's domain
   * deadline is a deposit burn.
   */
  domainValidityWindowSeconds: number

  /** Reservation lease (plan U5): re-drive allowed once a reserved row's lease lapses. */
  reservationLeaseSeconds: number
  /** Max reserve attempts per (device, name) before giving up (plan U5). */
  maxClaimAttempts: number

  // ── a1 gasless stack (paymaster + bundler) — required only when enabled ──
  /** L1 JSON-RPC endpoint for the paymaster/bundler clients. */
  l1RpcUrl?: string
  /** Deployed OxideAccountFactory (bundler bootstrap predicts/deploys through it). */
  factory?: Address
  /** Deployed stock OxidePaymaster the sponsor signs for. */
  paymaster?: Address
  /**
   * Harness-only escape hatch: skip the bundler-allowlist startup preflight so the e2e can
   * boot against a deliberately non-allowlisting paymaster. Never set by `loadConfig` —
   * production always runs the preflight regardless of IS_TEST_MODE.
   */
  skipBundlerAllowlistPreflight?: boolean
  /** Bundler EOA signer material (relays handleOps). Exactly one when "bundler" enabled. */
  bundlerPrivateKey?: Hex
  bundlerKmsKeyArn?: string
  /** Paymaster sponsor signer material (EIP-191). Exactly one when "paymaster" enabled. */
  paymasterSignerPrivateKey?: Hex
  paymasterSignerKmsKeyArn?: string

  /**
   * Sponsorship validity window (validUntil = now + this). Hours-scale so the server can hold
   * and drive a client-signed op through fee spikes without forcing a re-sign.
   */
  paymasterValidityWindowSeconds: number
  /** Server-set paymaster verification/postOp gas (not caller-controlled). */
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint

  /** Tier-A per-op gas ceilings (measured on anvil at U5/U8, tightened from these). */
  gasCaps: GasCaps
  gasGate: GasGateConfig
  /** Competitive-fee floors for bundler txs and sponsored userOps. */
  feeFloors: FeeFloors
  /** Conservative per-op max paymaster cost, basis of the U7 funding thresholds. */
  perOpMaxCostWei: bigint
  /** Per-subject global signup quota (§4.2 Sybil backstop) — a device, or an X account. */
  signupQuotaPerDevice: number
  /** Credentials the gate accepts. Defaults to App Attest only. */
  acceptedCredentials: AcceptedCredential[]
  /** X sign-in config; required when "xauth" is enabled or "x-session" is accepted. */
  xAuth?: XAuthConfig
  /** Operator funding monitor (§4.4) — alarm-only by default. */
  funding: FundingConfig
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
    if (!valid.includes(c)) throw new Error(`OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS: unknown credential "${c}"`)
  }
  if (list.length === 0) throw new Error("OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS must name at least one credential")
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
 * dev/test-only. Production uses a KMS arn; an explicit ALLOW_RAW_KEYS=true is the
 * only non-test escape hatch (dev/anvil — a leaked Tier-A signer drains the
 * deposit with no on-chain ceiling).
 */
function assertRawKeyAllowed(envName: string, privateKey: Hex | undefined, isTestMode: boolean): void {
  if (privateKey && !isTestMode && process.env.ALLOW_RAW_KEYS !== "true") {
    throw new Error(
      `refusing a raw ${envName} outside IS_TEST_MODE — use a KMS key arn (plan §4.7), or set ` +
        `ALLOW_RAW_KEYS=true for an explicit local override`,
    )
  }
}

/** Exactly one of a privateKey / kmsKeyArn pair must be set for an enabled signer. */
function assertExactlyOneKey(label: string, privateKey: Hex | undefined, kmsKeyArn: string | undefined): void {
  if (!!privateKey === !!kmsKeyArn) {
    throw new Error(`exactly one of ${label} private key or KMS key arn must be set`)
  }
}

/**
 * Minimum gap between the domain NameClaim deadline and any sponsorship grant's validUntil.
 * Config-level backstop here; the paymaster additionally caps each grant per-op against the
 * deadline embedded in its calldata.
 */
export const GRANT_DEADLINE_MARGIN_SECONDS = 1800

/** Chains on which IS_TEST_MODE may run without an explicit override — local anvil/sandbox only. */
const DEV_CHAIN_IDS = new Set<bigint>([31337n])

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
function assertTestModeAllowed(chainId: bigint, isTestMode: boolean): void {
  if (!isTestMode) return
  if (process.env.ALLOW_TEST_MODE === "true") return
  // The dev-chain allowlist is only fail-closed when chainId is EXPLICIT: OXIDE_ACCOUNT_CHAIN_ID
  // defaults to 31337 (the sole allowlisted dev chain), so an operator who sets IS_TEST_MODE=true
  // but forgets chainId would silently satisfy the allowlist and run the App-Attest bypass on a
  // funded service. Require it explicitly under test mode.
  if (!process.env.OXIDE_ACCOUNT_CHAIN_ID) {
    throw new Error(
      "refusing IS_TEST_MODE=true with OXIDE_ACCOUNT_CHAIN_ID unset — it defaults to the dev chain " +
        "(31337) and would silently satisfy the test-mode allowlist, bypassing App-Attest. Set " +
        "OXIDE_ACCOUNT_CHAIN_ID explicitly (or ALLOW_TEST_MODE=true to override).",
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

export function loadConfig(): AccountServiceConfig {
  const enabledServices = parseEnabledServices(process.env.ENABLED_SERVICES)
  const acceptedCredentials = parseAcceptedCredentials(process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS)
  const IS_TEST_MODE = process.env.IS_TEST_MODE === "true"
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "31337")
  assertTestModeAllowed(chainId, IS_TEST_MODE)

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
    }
  }

  const domainOwnerPrivateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY as Hex | undefined
  const domainOwnerKmsKeyArn = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN
  if (enabledServices.includes("domain")) {
    assertExactlyOneKey("OXIDE_ACCOUNT_DOMAIN_OWNER", domainOwnerPrivateKey, domainOwnerKmsKeyArn)
    assertRawKeyAllowed("OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY", domainOwnerPrivateKey, IS_TEST_MODE)
  }

  const bundlerPrivateKey = process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY as Hex | undefined
  const bundlerKmsKeyArn = process.env.OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN
  const paymasterSignerPrivateKey = process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY as Hex | undefined
  const paymasterSignerKmsKeyArn = process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN

  let l1RpcUrl = process.env.OXIDE_ACCOUNT_L1_RPC_URL
  let factory: Address | undefined
  let paymaster: Address | undefined

  if (enabledServices.includes("paymaster")) {
    if (!l1RpcUrl) throw new Error("OXIDE_ACCOUNT_L1_RPC_URL is required when 'paymaster' is enabled")
    assertExactlyOneKey("OXIDE_ACCOUNT_PAYMASTER_SIGNER", paymasterSignerPrivateKey, paymasterSignerKmsKeyArn)
    assertRawKeyAllowed("OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY", paymasterSignerPrivateKey, IS_TEST_MODE)
  }
  if (enabledServices.includes("bundler")) {
    if (!l1RpcUrl) throw new Error("OXIDE_ACCOUNT_L1_RPC_URL is required when 'bundler' is enabled")
    factory = requireAddress("OXIDE_ACCOUNT_FACTORY", process.env.OXIDE_ACCOUNT_FACTORY)
    assertExactlyOneKey("OXIDE_ACCOUNT_BUNDLER", bundlerPrivateKey, bundlerKmsKeyArn)
    assertRawKeyAllowed("OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY", bundlerPrivateKey, IS_TEST_MODE)
  }
  // The paymaster address is needed by the paymaster sponsor AND by the bundler relay,
  // which re-validates that a relayed op names our paymaster — load it for either.
  if (enabledServices.includes("paymaster") || enabledServices.includes("bundler")) {
    paymaster = requireAddress("OXIDE_ACCOUNT_PAYMASTER", process.env.OXIDE_ACCOUNT_PAYMASTER)
  }

  const domainValidityWindowSeconds = parseInt(
    process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS ?? "21600",
    10,
  )
  const paymasterValidityWindowSeconds = parseInt(
    process.env.OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS ?? "14400",
    10,
  )
  // Sponsored ops embed the domain deadline; a grant that outlives it burns deposit on an
  // execution revert. Fail closed on a window pairing that makes that possible.
  if (
    enabledServices.includes("paymaster") &&
    domainValidityWindowSeconds < paymasterValidityWindowSeconds + GRANT_DEADLINE_MARGIN_SECONDS
  ) {
    throw new Error(
      `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS (${domainValidityWindowSeconds}) must exceed ` +
        `OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS (${paymasterValidityWindowSeconds}) by at ` +
        `least ${GRANT_DEADLINE_MARGIN_SECONDS}s — a sponsorship grant must never outlive its ` +
        `op's NameClaim deadline`,
    )
  }

  const gasCaps: GasCaps = {
    maxVerificationGasLimit: BigInt(process.env.OXIDE_ACCOUNT_MAX_VERIFICATION_GAS_LIMIT ?? "500000"),
    maxCallGasLimit: BigInt(process.env.OXIDE_ACCOUNT_MAX_CALL_GAS_LIMIT ?? "1000000"),
    maxPreVerificationGas: BigInt(process.env.OXIDE_ACCOUNT_MAX_PRE_VERIFICATION_GAS ?? "500000"),
    maxFeePerGas: BigInt(process.env.OXIDE_ACCOUNT_MAX_FEE_PER_GAS ?? "200000000000"),
    maxPriorityFeePerGas: BigInt(process.env.OXIDE_ACCOUNT_MAX_PRIORITY_FEE_PER_GAS ?? "20000000000"),
  }

  const feeFloors: FeeFloors = {
    tipFloorWei: BigInt(process.env.OXIDE_ACCOUNT_TIP_FLOOR_WEI ?? "2000000000"),
    baseFeeMultiplierPct: BigInt(process.env.OXIDE_ACCOUNT_BASE_FEE_MULT_PCT ?? "300"),
    userOpTipFloorWei: BigInt(process.env.OXIDE_ACCOUNT_USEROP_TIP_FLOOR_WEI ?? "1000000000"),
    userOpMaxFeeFloorWei: BigInt(process.env.OXIDE_ACCOUNT_USEROP_MAXFEE_FLOOR_WEI ?? "2000000000"),
  }
  // A floor above its cap makes every op unsponsorable; a tip floor above the maxFee floor is
  // self-contradictory. Fail closed at boot rather than 400 on every request.
  if (feeFloors.userOpMaxFeeFloorWei > gasCaps.maxFeePerGas) {
    throw new Error(
      "OXIDE_ACCOUNT_USEROP_MAXFEE_FLOOR_WEI exceeds OXIDE_ACCOUNT_MAX_FEE_PER_GAS — every op would be rejected",
    )
  }
  if (feeFloors.userOpTipFloorWei > gasCaps.maxPriorityFeePerGas) {
    throw new Error(
      "OXIDE_ACCOUNT_USEROP_TIP_FLOOR_WEI exceeds OXIDE_ACCOUNT_MAX_PRIORITY_FEE_PER_GAS — every op would be rejected",
    )
  }
  if (feeFloors.userOpTipFloorWei > feeFloors.userOpMaxFeeFloorWei) {
    throw new Error("OXIDE_ACCOUNT_USEROP_TIP_FLOOR_WEI exceeds OXIDE_ACCOUNT_USEROP_MAXFEE_FLOOR_WEI")
  }

  // Real money only: a spam-driven testnet base fee is unrelated to what an onboarding costs.
  // An EMPTY override is treated as absent, not as zero — `BigInt("")` is 0n, so a blank secret
  // would otherwise disable the ceiling on mainnet silently, which is the one place it must hold.
  const ceilingOverride = process.env.OXIDE_ACCOUNT_SPONSOR_MAX_BASE_FEE_WEI?.trim()
  const gasGate: GasGateConfig = {
    maxBaseFeeWei: BigInt(
      ceilingOverride || (chainId === BigInt(L1_CHAIN_ID.MAINNET) ? MAINNET_MAX_BASE_FEE_WEI : "0"),
    ),
    retryAfterSec: parseInt(process.env.OXIDE_ACCOUNT_GAS_GATE_RETRY_AFTER_SEC?.trim() || "300", 10),
  }
  // A transaction admitted at the ceiling still has to be priceable: the driver bids
  // `baseFee × multiplier + tip`, so if that exceeds the cap at the ceiling the gate would pass ops
  // the driver cannot price competitively, and they would sit unmined until their deadline.
  const maxBidAtCeiling =
    (gasGate.maxBaseFeeWei * feeFloors.baseFeeMultiplierPct) / 100n + feeFloors.tipFloorWei
  if (gasGate.maxBaseFeeWei > 0n && maxBidAtCeiling > gasCaps.maxFeePerGas) {
    throw new Error(
      `OXIDE_ACCOUNT_SPONSOR_MAX_BASE_FEE_WEI leaves no fee headroom: at the ceiling the driver would ` +
        `bid ${maxBidAtCeiling} wei, above OXIDE_ACCOUNT_MAX_FEE_PER_GAS (${gasCaps.maxFeePerGas}). ` +
        `Lower the ceiling, lower OXIDE_ACCOUNT_BASE_FEE_MULT_PCT, or raise the cap.`,
    )
  }

  return {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.accountService,
    enabledServices,
    IS_TEST_MODE,
    freeze: process.env.FREEZE === "true",
    asyncEnabled: process.env.OXIDE_ACCOUNT_ASYNC_ENABLED === "true",
    chainId,
    registry: requireAddress("OXIDE_ACCOUNT_REGISTRY", process.env.OXIDE_ACCOUNT_REGISTRY),
    domainOwnerPrivateKey,
    domainOwnerKmsKeyArn,
    domainValidityWindowSeconds,
    reservationLeaseSeconds: parseInt(process.env.ACCOUNT_RESERVATION_LEASE_SECONDS ?? "120", 10),
    maxClaimAttempts: parseInt(process.env.ACCOUNT_MAX_CLAIM_ATTEMPTS ?? "5", 10),
    l1RpcUrl,
    factory,
    paymaster,
    bundlerPrivateKey,
    bundlerKmsKeyArn,
    paymasterSignerPrivateKey,
    paymasterSignerKmsKeyArn,
    paymasterValidityWindowSeconds,
    feeFloors,
    gasGate,
    paymasterVerificationGasLimit: BigInt(
      process.env.OXIDE_ACCOUNT_PAYMASTER_VERIFICATION_GAS_LIMIT ?? "100000",
    ),
    paymasterPostOpGasLimit: BigInt(process.env.OXIDE_ACCOUNT_PAYMASTER_POSTOP_GAS_LIMIT ?? "50000"),
    gasCaps,
    perOpMaxCostWei: BigInt(process.env.OXIDE_ACCOUNT_PER_OP_MAX_COST_WEI ?? "430000000000000000"),
    signupQuotaPerDevice: parseInt(process.env.OXIDE_ACCOUNT_SIGNUP_QUOTA_PER_DEVICE ?? "3", 10),
    acceptedCredentials,
    xAuth,
    funding: {
      enabled: process.env.OXIDE_ACCOUNT_FUNDING_MONITOR_ENABLED === "true",
      pollIntervalMs: parseInt(process.env.OXIDE_ACCOUNT_FUNDING_POLL_INTERVAL_MS ?? "60000", 10),
      warnOps: parseInt(process.env.OXIDE_ACCOUNT_FUNDING_WARN_OPS ?? "50", 10),
      pageOps: parseInt(process.env.OXIDE_ACCOUNT_FUNDING_PAGE_OPS ?? "20", 10),
      criticalOps: parseInt(process.env.OXIDE_ACCOUNT_FUNDING_CRITICAL_OPS ?? "5", 10),
      autoTopUp: process.env.OXIDE_ACCOUNT_FUNDING_AUTO_TOPUP === "true",
      topUpToOps: parseInt(process.env.OXIDE_ACCOUNT_FUNDING_TOPUP_TO_OPS ?? "50", 10),
      dailyTopUpCapWei: BigInt(process.env.OXIDE_ACCOUNT_FUNDING_DAILY_TOPUP_CAP_WEI ?? "0"),
    },
  }
}
