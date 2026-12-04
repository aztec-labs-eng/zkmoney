/**
 * account-service configuration.
 *
 * The contract and key vars, plus the generic operational knobs the plan §6 specifies.
 *
 * `ENABLED_SERVICES` gates which sub-services mount; "domain" (the only sub-service today) is the
 * claim server itself.
 */

import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  registrationFloor,
  SERVICE_PORTS,
  WITHDRAW_RELAYER_TIP,
} from "@obsidion/core/constants"
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { RegistrationKind } from "@obsidion/core/types"
import { REGISTRATION_SWEEP_FEE } from "@obsidion/l1-contracts/deploy/index.js"
import type { Address, Hex } from "viem"
import type { GoldenTicketConfig } from "./goldenTicket/verifier.js"
import type { LinkTicketConfig } from "./linkTicket/linkTicket.js"

export type SubService = "domain"

/** The credentials `/domain/sign` accepts. Bootstrap-key is the only kind today. */
export type AcceptedCredential = "bootstrap-key"

export interface AccountServiceConfig {
  port: number
  enabledServices: SubService[]
  /** Skip credential verification + rate limits (local harness / CI). */
  IS_TEST_MODE: boolean
  /** Emergency kill-switch (plan §4.7): every mutating handler 503s, no restart. */
  freeze: boolean

  /** L1 chain the Registry / OxideAccounts live on (EIP-712 domain chainId). */
  chainId: bigint
  /** Deployed Registry address (EIP-712 verifyingContract for NameClaim). */
  registry: Address
  /**
   * Deployed RegistrationController address (EIP-712 verifyingContract for SignedTerms — its own
   * contract, not the Registry). Unset disables terms issuance entirely: /domain/sign responses
   * carry no terms and the contract's immutable schedule applies.
   */
  registrationController?: Address
  /**
   * Deployed OxideAccountFactory. `/domain/account` predicts a bootstrap key's OxideAccount
   * against it; unset, that route answers 503 and every other route is unaffected.
   */
  accountFactory?: Address
  /** The wire domain the resolved manifest pins. Unset where the entry leaves it to the app. */
  ensDomain?: string
  /** The deployment executor's `FEE()`, which a golden ticket's burn pays. Unset where it was not read. */
  withdrawalFee?: bigint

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
  /** How long a reservation holds a name from its FIRST reserve (campaign spec: 7 days);
   *  re-signs inside a live hold never extend it. */
  reservationHoldSeconds: number
  /** Max reserve attempts per (device, name) before giving up (plan U5). */
  maxClaimAttempts: number

  /** Standard schedule SignedTerms quotes (wei bigints). Required when registrationController is set. */
  registrationFee: bigint
  registrationMin: bigint
  /**
   * The relayer's cut every registration sweep pays, an immutable on the deployed RegistrationSIPA.
   * Defaults to the SDK's `REGISTRATION_SWEEP_FEE`; a sandbox deployed with another fee sets it.
   */
  registrationSweepFee: bigint
  /**
   * Reduced schedule for earned tags. The fee cannot sign away entirely: the registration sweep pays
   * the relayer `registrationSweepFee` out of it and the controller rejects a fee below that, so
   * the fee defaults to exactly the sweep fee. The minimum has no default: every deployment states
   * the opening balance it enforces.
   */
  earnedFee: bigint
  earnedMin: bigint
  /**
   * Schedule a redeemed golden ticket buys out of the same cap (env ACCOUNT_GOLDEN_TICKET_FEE /
   * _MIN): the sweep fee and no minimum by default, the link's bridge remainder being the opening
   * balance. The fee must be above 0 and at least `registrationSweepFee`.
   */
  ticketFee: bigint
  ticketMin: bigint
  /**
   * Total reduced-schedule grants ever issued, earned tags and golden tickets together
   * (the campaign's "first Y names free").
   * 0 (default) quotes every name the standard schedule. Env stays ACCOUNT_FREE_WAIVER_MAX for
   * deploy compatibility.
   */
  earnedTagMax: number

  /**
   * Keys limiter counters so client identifiers are never stored in the clear. Must be the SAME
   * value on every replica — a per-process secret would make each one count the same client
   * separately, which is the bug the shared store exists to fix.
   */
  rateLimitPepper: string

  /**
   * Shared secret letting a server-side caller name the viewer it is proxying for, so its own
   * egress address does not become one rate-limit budget for all of that caller's users. Empty
   * disables the header entirely. Set identically here and on the campaign.
   */
  trustedProxyToken: string

  /** L1 JSON-RPC endpoint for the domain signer's chain-time clock (DomainService.chainNow). Falls back to wall time when unset. */
  l1RpcUrl?: string
  l1RpcSource?: "env" | "profile"

  /** Credentials the gate accepts. Defaults to bootstrap-key, the only kind today. */
  acceptedCredentials: AcceptedCredential[]
  /** Paylink golden ticket waiver; unset leaves POST /domain/golden-ticket unmounted. */
  goldenTicket?: GoldenTicketConfig
  /** Link SIPA ticket waiver; unset leaves POST /domain/link-ticket unmounted. */
  linkTicket?: LinkTicketConfig
}

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required`)
  return v
}

/** Non-negative safe-integer env, base 10 digits only: a count of blocks or of grants. */
function parseCountEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (raw === undefined || raw === "") return fallback
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a base-10 non-negative integer (got "${raw}")`)
  }
  const v = Number(raw)
  if (!Number.isSafeInteger(v)) throw new Error(`${name} is too large (got "${raw}")`)
  return v
}

/** Non-negative bigint-in-string env. No `fallback` makes it required. */
function parseBigIntEnv(name: string, fallback?: bigint): bigint {
  const raw = process.env[name]
  if (raw === undefined || raw === "") {
    if (fallback === undefined) throw new Error(`${name} is required`)
    return fallback
  }
  let v: bigint
  try {
    v = BigInt(raw)
  } catch {
    throw new Error(`${name} must be a base-10 integer (got "${raw}")`)
  }
  if (v < 0n) throw new Error(`${name} must be non-negative (got "${raw}")`)
  return v
}

function parseAcceptedCredentials(raw: string | undefined): AcceptedCredential[] {
  const valid: AcceptedCredential[] = ["bootstrap-key"]
  const list = (raw ?? "bootstrap-key")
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
  const valid: SubService[] = ["domain"]
  const list = (raw ?? "domain")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as SubService[]
  for (const s of list) {
    if (!valid.includes(s)) throw new Error(`ENABLED_SERVICES: unknown sub-service "${s}"`)
  }
  return list.length ? list : ["domain"]
}

/**
 * Operator keys are root keys (§4.7) — a raw private key in the environment is
 * dev/test-only. Production uses a KMS arn; an explicit ALLOW_RAW_KEYS=true is
 * the only non-test escape hatch (dev/anvil).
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

/**
 * `names` are the env vars this kind's schedule was read from; every refusal names them, so an
 * operator reading the boot log knows which value to adjust.
 */
function assertCorrectSchedule(
  kind: RegistrationKind,
  min: bigint,
  fee: bigint,
  sweepFee: bigint,
  names: { min: string; fee: string },
): void {
  if (min <= 0n) {
    throw new Error(
      `the ${kind} registration minimum (${min}) must be positive; the signer refuses a schedule ` +
        `with no opening balance; raise ${names.min}`,
    )
  }

  if (fee < sweepFee) {
    throw new Error(
      `the ${kind} registration fee (${fee}) is below the sweep fee (${sweepFee}); every ` +
        "registration sweep on that schedule would revert with RegistrationController__FeeBelowRelayerFee" +
        `; raise ${names.fee}`,
    )
  }

  const ask = REGISTRATION_ASK_DEPOSIT_TOTAL[kind]
  const floor = registrationFloor({ min, fee })
  if (floor > ask) {
    throw new Error(
      `the ${kind} registration floor (${floor}) exceeds the deposit asked for (${ask}); every ` +
        `deposit of the ask would be refused; lower ${names.min} or ${names.fee}`,
    )
  }
}

/** Chains on which IS_TEST_MODE may run without an explicit override — local anvil/sandbox only. */
const DEV_CHAIN_IDS = new Set<bigint>([31337n])

/**
 * IS_TEST_MODE makes the credential gate a pass-through and disables rate limits — a local/CI
 * affordance. On any real deployment that's a full auth bypass on a signing service, so this is
 * fail-closed via an allowlist (not a public-chain denylist, which silently permits unlisted public
 * chains): permit it only on a recognized local dev chain (anvil/sandbox 31337) AND with a
 * non-deployed NODE_ENV (unset/test/development); refuse on every other chain or any deployed tier
 * unless an explicit ALLOW_TEST_MODE=true override is set (mirrors the raw-key escape hatch above).
 */
function assertTestModeAllowed(chainId: bigint, isTestMode: boolean): void {
  if (!isTestMode) return
  if (process.env.ALLOW_TEST_MODE === "true") return
  const nodeEnv = process.env.NODE_ENV
  const deployedTier = !!nodeEnv && nodeEnv !== "test" && nodeEnv !== "development"
  if (!DEV_CHAIN_IDS.has(chainId) || deployedTier) {
    const reason = !DEV_CHAIN_IDS.has(chainId) ? `chainId ${chainId}` : `NODE_ENV=${nodeEnv}`
    const allowed = [...DEV_CHAIN_IDS].map((c) => c.toString()).join(", ")
    throw new Error(
      `refusing IS_TEST_MODE=true on ${reason} — it disables the credential gate + rate limits (a ` +
        `full auth bypass). IS_TEST_MODE is allowed only on a local dev chain (${allowed}) with ` +
        `NODE_ENV unset/test/development; set ALLOW_TEST_MODE=true for a deliberate override.`,
    )
  }
}

/** The chain-bound half of the config: resolved from the config profile + oxide manifest at boot. */
export interface ProfileSuppliedConfig {
  chainId: bigint
  l1RpcUrl: string
  registry: Address
  registrationController?: Address
  accountFactory?: Address
  ensDomain?: string
  withdrawalFee?: bigint
  l2Token: string
  nodeUrl: string
  paylinkDirectClassId?: string
  paylinkEmailClassId?: string
  artifactManifest?: GoldenTicketConfig["artifactManifest"]
}

/**
 * A ticket fee of 0 or below the sweep fee signs a quote that can never register:
 * RegistrationController reverts with FeeBelowRelayerFee. Checked whenever tickets are accepted.
 */
function assertTicketScheduleRegistrable(config: AccountServiceConfig): void {
  if (!(config.goldenTicket || config.linkTicket) || !config.registrationController) return
  if (config.ticketFee <= 0n || config.ticketFee < config.registrationSweepFee) {
    throw new Error(
      `ACCOUNT_GOLDEN_TICKET_FEE=${config.ticketFee} must be above 0 and at least the ` +
        `registration sweep fee ${config.registrationSweepFee} (ACCOUNT_REGISTRATION_SWEEP_FEE); ` +
        "RegistrationController refuses a fee below the relayer's cut",
    )
  }
}

/**
 * A ticket must buy something: terms issuance and a reduced cap must be on, the account factory
 * the reduced sign predicts the holder's OxideAccount against must be known, and the threshold
 * must leave the recipient more than the gross burn a ticket registration needs. The prover tip is
 * priced at zero: the wallet adds one only when the note covers it.
 */
function assertGoldenTicketFundable(config: AccountServiceConfig): void {
  const ticket = config.goldenTicket
  if (!ticket) return
  if (!config.registrationController || config.earnedTagMax <= 0) {
    throw new Error(
      "golden tickets need terms issuance (a RegistrationController in the profile) and " +
        "ACCOUNT_FREE_WAIVER_MAX above 0, or a redeemed ticket buys nothing",
    )
  }
  if (!config.accountFactory) {
    throw new Error(
      "golden tickets need an accountFactory in the oxide manifest: the reduced sign predicts the " +
        "ticket holder's OxideAccount against it, so a ticket redeemed without one could never be spent",
    )
  }
  if (config.withdrawalFee === undefined) {
    throw new Error(
      "golden tickets need the deployment executor's withdrawal fee, which every ticket burn pays",
    )
  }
  const { burn } = goldenTicketQuote(
    { fee: config.ticketFee, min: config.ticketMin },
    {
      bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
      withdrawalFee: config.withdrawalFee,
      relayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 0n,
    },
  )
  if (ticket.threshold <= burn) {
    throw new Error(
      `ACCOUNT_GOLDEN_TICKET_THRESHOLD=${ticket.threshold} must exceed the registration burn ` +
        `${burn} (ticket fee ${config.ticketFee}, ticket min ${config.ticketMin}, ` +
        `bridge remainder ${GOLDEN_TICKET_BRIDGE_REMAINDER}, withdrawal fee ${config.withdrawalFee}, ` +
        `relayer tip ${WITHDRAW_RELAYER_TIP})`,
    )
  }
}

export function loadConfig(profile: ProfileSuppliedConfig): AccountServiceConfig {
  const enabledServices = parseEnabledServices(process.env.ENABLED_SERVICES)
  const acceptedCredentials = parseAcceptedCredentials(
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS,
  )
  const IS_TEST_MODE = process.env.IS_TEST_MODE === "true"
  const chainId = profile.chainId
  assertTestModeAllowed(chainId, IS_TEST_MODE)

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

  const registrationController = profile.registrationController
  // With a terms contract configured, a forgotten standard schedule must fail loudly at boot —
  // defaulting to 0 would silently sign every registration free.
  const standardFallback = registrationController ? undefined : 0n
  const registrationFee = parseBigIntEnv("ACCOUNT_REGISTRATION_FEE", standardFallback)
  const registrationMin = parseBigIntEnv("ACCOUNT_REGISTRATION_MIN", standardFallback)
  const registrationSweepFee = parseBigIntEnv(
    "ACCOUNT_REGISTRATION_SWEEP_FEE",
    REGISTRATION_SWEEP_FEE,
  )
  const earnedFee = parseBigIntEnv("ACCOUNT_REGISTRATION_EARNED_FEE", registrationSweepFee)
  const earnedMin = parseBigIntEnv("ACCOUNT_REGISTRATION_EARNED_MIN", standardFallback)
  if (registrationController) {
    assertCorrectSchedule("standard", registrationMin, registrationFee, registrationSweepFee, {
      min: "ACCOUNT_REGISTRATION_MIN",
      fee: "ACCOUNT_REGISTRATION_FEE",
    })
    assertCorrectSchedule("earned_tag", earnedMin, earnedFee, registrationSweepFee, {
      min: "ACCOUNT_REGISTRATION_EARNED_MIN",
      fee: "ACCOUNT_REGISTRATION_EARNED_FEE",
    })
  }

  const ticketFee = parseBigIntEnv("ACCOUNT_GOLDEN_TICKET_FEE", registrationSweepFee)
  const ticketMin = parseBigIntEnv("ACCOUNT_GOLDEN_TICKET_MIN", 0n)

  // The ONE value the env wins over the profile on, and the exception is load-bearing: a keyed RPC
  // endpoint is a credential, which is why it is an SSM SecureString. A profile is served publicly,
  // so it structurally cannot carry one — its `l1RpcUrl` is a public node by necessity. Letting the
  // document win would silently move a funded operator off its paid provider onto a shared node on
  // the first boot. A trimmed-blank env value counts as unset and falls back to the profile — a
  // deploy pipeline that writes every allowlisted key writes "" for the ones nobody set.
  const envL1RpcUrl = process.env.OXIDE_ACCOUNT_L1_RPC_URL?.trim()
  const l1RpcUrl = envL1RpcUrl || profile.l1RpcUrl

  const config: AccountServiceConfig = {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.accountService,
    enabledServices,
    IS_TEST_MODE,
    freeze: process.env.FREEZE === "true",
    chainId,
    registry: profile.registry,
    registrationController,
    accountFactory: profile.accountFactory,
    ensDomain: profile.ensDomain,
    withdrawalFee: profile.withdrawalFee,
    domainOwnerPrivateKey,
    domainOwnerKmsKeyArn,
    domainValidityWindowSeconds: parseInt(
      process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS ?? "3600",
      10,
    ),
    reservationLeaseSeconds: parseInt(process.env.ACCOUNT_RESERVATION_LEASE_SECONDS ?? "120", 10),
    reservationHoldSeconds: parseInt(process.env.ACCOUNT_RESERVATION_HOLD_SECONDS ?? "604800", 10),
    maxClaimAttempts: parseInt(process.env.ACCOUNT_MAX_CLAIM_ATTEMPTS ?? "5", 10),
    registrationFee,
    registrationMin,
    registrationSweepFee,
    earnedFee,
    earnedMin,
    ticketFee,
    ticketMin,
    earnedTagMax: parseInt(process.env.ACCOUNT_FREE_WAIVER_MAX ?? "0", 10),
    // No default: a shared constant would be no secret at all, and a per-process random value
    // would silently un-share the counters. Only needed outside test mode, where the limiters
    // are pass-throughs and the store is never constructed.
    rateLimitPepper: IS_TEST_MODE ? "" : requireEnv("ACCOUNT_RATE_LIMIT_PEPPER"),
    // Optional: unset simply means every caller is rate-limited on its own socket peer, which is
    // right for browsers and wrong only for a server-side proxy fronting many viewers.
    trustedProxyToken: process.env.ACCOUNT_TRUSTED_PROXY_TOKEN ?? "",
    l1RpcUrl,
    l1RpcSource: envL1RpcUrl ? "env" : "profile",
    acceptedCredentials,
    goldenTicket: parseGoldenTicket(profile),
    linkTicket: parseLinkTicket(),
  }
  assertTicketScheduleRegistrable(config)
  assertGoldenTicketFundable(config)
  assertLinkTicketFundable(config)
  return config
}

/**
 * ACCOUNT_GOLDEN_TICKET_THRESHOLD turns tickets on. Everything else the proof commits to comes from
 * the deployment the service booted on, the same profile version and oxide entry the wallet reads:
 * the pinned entry's l2Token, and the version's paylink class ids, reviewed artifact manifest and
 * Aztec node.
 * ACCOUNT_GOLDEN_TICKET_PAUSED=1 keeps the config (and its boot guards) but stops issuing tickets.
 */
/**
 * A link ticket must buy something, as a golden ticket must: terms issuance and a reduced cap on,
 * the account factory known, an L1 client to read the link with, and a threshold above what the
 * registration SIPA must hold.
 */
function assertLinkTicketFundable(config: AccountServiceConfig): void {
  const ticket = config.linkTicket
  if (!ticket) return
  if (!config.registrationController || config.earnedTagMax <= 0) {
    throw new Error(
      "link tickets need terms issuance (a RegistrationController in the profile) and " +
        "ACCOUNT_FREE_WAIVER_MAX above 0, or a redeemed ticket buys nothing",
    )
  }
  if (!config.accountFactory) {
    throw new Error("link tickets need an accountFactory in the oxide manifest")
  }
  if (!config.l1RpcUrl) {
    throw new Error("link tickets need an L1 RPC: the service reads each link SIPA on L1")
  }
  const floor = config.ticketFee + config.ticketMin
  if (ticket.threshold <= floor) {
    throw new Error(
      `ACCOUNT_LINK_TICKET_THRESHOLD=${ticket.threshold} must be above the ${floor} a ticket ` +
        "registration needs at its registration SIPA",
    )
  }
}

function parseAddressEnv(name: string): Address {
  const raw = process.env[name]?.trim() ?? ""
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error(`${name} must be a 0x 20-byte address`)
  return raw as Address
}

/** Link tickets are on when ACCOUNT_LINK_TICKET_THRESHOLD is set. */
function parseLinkTicket(): LinkTicketConfig | undefined {
  if (!process.env.ACCOUNT_LINK_TICKET_THRESHOLD?.trim()) return undefined
  const funders = (process.env.ACCOUNT_LINK_TICKET_FUNDERS ?? "")
    .split(",")
    .map((funder) => funder.trim())
    .filter(Boolean)
  if (funders.length === 0 || funders.some((funder) => !/^0x[0-9a-fA-F]{40}$/.test(funder))) {
    throw new Error(
      "ACCOUNT_LINK_TICKET_FUNDERS must list the 0x 20-byte addresses whose links buy a ticket",
    )
  }
  return {
    factory: parseAddressEnv("ACCOUNT_LINK_SIPA_FACTORY"),
    token: parseAddressEnv("ACCOUNT_LINK_TICKET_TOKEN"),
    threshold: parseBigIntEnv("ACCOUNT_LINK_TICKET_THRESHOLD"),
    funders: funders as Address[],
    expiryMarginSeconds: parseCountEnv("ACCOUNT_LINK_TICKET_EXPIRY_MARGIN", 3600),
    paused: ["1", "true"].includes(process.env.ACCOUNT_LINK_TICKET_PAUSED?.trim() ?? ""),
  }
}

function parseGoldenTicket(profile: ProfileSuppliedConfig): GoldenTicketConfig | undefined {
  if (!process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD?.trim()) return undefined
  const field = /^0x[0-9a-fA-F]{64}$/
  if (!field.test(profile.l2Token) || isAllZeroHex(profile.l2Token)) {
    throw new Error(
      "golden tickets need a non-zero 0x 32-byte l2Token in the selected oxide deployment",
    )
  }
  if (!profile.nodeUrl) {
    throw new Error("golden tickets need a nodeUrl in the selected config profile version")
  }
  const classIds = [profile.paylinkDirectClassId, profile.paylinkEmailClassId]
  const invalid = (["paylinkDirect", "paylinkEmail"] as const).filter(
    (_, i) => !field.test(classIds[i] ?? ""),
  )
  if (invalid.length > 0) {
    throw new Error(
      `golden tickets need a 0x 32-byte class id for ${invalid.join(" and ")} in the selected ` +
        "config profile version",
    )
  }
  return {
    threshold: parseBigIntEnv("ACCOUNT_GOLDEN_TICKET_THRESHOLD"),
    token: profile.l2Token as Hex,
    classIds: classIds as [Hex, Hex],
    artifactManifest: profile.artifactManifest,
    nodeUrl: profile.nodeUrl,
    nodeApiKey: process.env.AZTEC_NODE_API_KEY?.trim() || undefined,
    rootWindowBlocks: parseCountEnv("ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW", 200),
    paused: ["1", "true"].includes(process.env.ACCOUNT_GOLDEN_TICKET_PAUSED?.trim() ?? ""),
  }
}
