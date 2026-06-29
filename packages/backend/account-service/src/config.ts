/**
 * account-service configuration.
 *
 * Env names follow oxide's `@oxide/account-service` reference (re-grounded
 * 2026-06-29 against the sibling checkout, commit 88c223b) for the contract /
 * key vars, plus the generic operational knobs the plan §6 specifies.
 *
 * `ENABLED_SERVICES` gates which sub-services mount (plan D3): "domain" for the
 * standalone a2 path, "domain,paymaster,bundler" for the full gasless a1 path.
 * Only "domain" is implemented today.
 */

import { SERVICE_PORTS } from "@obsidion/core/constants"
import type { Address, Hex } from "viem"

export type SubService = "domain" | "paymaster" | "bundler"

export interface AccountServiceConfig {
  port: number
  enabledServices: SubService[]
  /** Skip App-Attest verification + rate limits (local harness / CI). */
  IS_TEST_MODE: boolean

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

  /** App-Attest overrides for the production verifier (pending Q4 port). */
  appAttestRootCaPem?: string
  appAttestAppId?: string
}

function parseEnabledServices(raw: string | undefined): SubService[] {
  const valid: SubService[] = ["domain", "paymaster", "bundler"]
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
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) {
    throw new Error(`${name} must be a 0x-prefixed 20-byte address (got "${v ?? ""}")`)
  }
  return v as Address
}

export function loadConfig(): AccountServiceConfig {
  const enabledServices = parseEnabledServices(process.env.ENABLED_SERVICES)
  const IS_TEST_MODE = process.env.IS_TEST_MODE === "true"

  for (const s of enabledServices) {
    if (s !== "domain") {
      throw new Error(
        `ENABLED_SERVICES includes "${s}", which is not implemented yet (a1 paymaster/bundler is ` +
          `deferred behind Q1 — plan §7). Only "domain" is available.`,
      )
    }
  }

  const domainOwnerPrivateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY as Hex | undefined
  const domainOwnerKmsKeyArn = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN
  if (enabledServices.includes("domain")) {
    if (!!domainOwnerPrivateKey === !!domainOwnerKmsKeyArn) {
      throw new Error(
        "exactly one of OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY or " +
          "OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN must be set",
      )
    }
  }

  // The immutable domainOwner is a root key (§4.7) — a raw private key in the
  // environment is dev/test-only. Production uses a KMS arn; an explicit
  // ALLOW_RAW_KEYS=true is the only non-test escape hatch.
  if (domainOwnerPrivateKey && !IS_TEST_MODE && process.env.ALLOW_RAW_KEYS !== "true") {
    throw new Error(
      "refusing a raw OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY outside IS_TEST_MODE — use a " +
        "KMS key arn (plan §4.7), or set ALLOW_RAW_KEYS=true for an explicit local override",
    )
  }

  return {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.accountService,
    enabledServices,
    IS_TEST_MODE,
    chainId: BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "31337"),
    registry: requireAddress("OXIDE_ACCOUNT_REGISTRY", process.env.OXIDE_ACCOUNT_REGISTRY),
    domainOwnerPrivateKey,
    domainOwnerKmsKeyArn,
    domainValidityWindowSeconds: parseInt(
      process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS ?? "3600",
      10,
    ),
    reservationLeaseSeconds: parseInt(process.env.ACCOUNT_RESERVATION_LEASE_SECONDS ?? "120", 10),
    maxClaimAttempts: parseInt(process.env.ACCOUNT_MAX_CLAIM_ATTEMPTS ?? "5", 10),
    appAttestRootCaPem: process.env.APP_ATTEST_ROOT_CA_PEM,
    appAttestAppId: process.env.APP_ATTEST_APP_ID,
  }
}
