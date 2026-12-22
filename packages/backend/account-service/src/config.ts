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

export type SubService = "domain"

export type AcceptedCredential = "bootstrap-key"

export interface AccountServiceConfig {
  port: number
  enabledServices: SubService[]
  IS_TEST_MODE: boolean
  freeze: boolean

  chainId: bigint
  registry: Address
  registrationController?: Address
  accountFactory?: Address
  ensDomain?: string
  withdrawalFee?: bigint

  domainOwnerPrivateKey?: Hex
  domainOwnerKmsKeyArn?: string

  domainValidityWindowSeconds: number

  reservationLeaseSeconds: number
  reservationHoldSeconds: number
  maxClaimAttempts: number

  registrationFee: bigint
  registrationMin: bigint
  registrationSweepFee: bigint
  earnedFee: bigint
  earnedMin: bigint
  ticketFee: bigint
  ticketMin: bigint
  earnedTagMax: number

  rateLimitPepper: string

  trustedProxyToken: string

  l1RpcUrl?: string
  l1RpcSource?: "env" | "profile"

  acceptedCredentials: AcceptedCredential[]
  goldenTicket?: GoldenTicketConfig
  pastUserLinkKey?: Buffer
}

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required`)
  return v
}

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

export function pastUserLinkKeyFromEnv(env: NodeJS.ProcessEnv = process.env): Buffer | undefined {
  const raw = env.ACCOUNT_PAST_USER_LINK_KEY?.trim()
  if (!raw) return undefined
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(
      "ACCOUNT_PAST_USER_LINK_KEY must be 64 hex characters (32 bytes, as `openssl rand -hex 32` prints)",
    )
  }
  return Buffer.from(raw, "hex")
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

function assertExactlyOneKey(
  label: string,
  privateKey: Hex | undefined,
  kmsKeyArn: string | undefined,
): void {
  if (!!privateKey === !!kmsKeyArn) {
    throw new Error(`exactly one of ${label} private key or KMS key arn must be set`)
  }
}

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

const DEV_CHAIN_IDS = new Set<bigint>([31337n])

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

function assertTicketScheduleRegistrable(config: AccountServiceConfig): void {
  if (!config.goldenTicket || !config.registrationController) return
  if (config.ticketFee <= 0n || config.ticketFee < config.registrationSweepFee) {
    throw new Error(
      `ACCOUNT_GOLDEN_TICKET_FEE=${config.ticketFee} must be above 0 and at least the ` +
        `registration sweep fee ${config.registrationSweepFee} (ACCOUNT_REGISTRATION_SWEEP_FEE); ` +
        "RegistrationController refuses a fee below the relayer's cut",
    )
  }
}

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
    rateLimitPepper: IS_TEST_MODE ? "" : requireEnv("ACCOUNT_RATE_LIMIT_PEPPER"),
    trustedProxyToken: process.env.ACCOUNT_TRUSTED_PROXY_TOKEN ?? "",
    l1RpcUrl,
    l1RpcSource: envL1RpcUrl ? "env" : "profile",
    acceptedCredentials,
    goldenTicket: parseGoldenTicket(profile),
    pastUserLinkKey: pastUserLinkKeyFromEnv(),
  }
  assertTicketScheduleRegistrable(config)
  assertGoldenTicketFundable(config)
  return config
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
