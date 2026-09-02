import type { Address } from "viem"
import type { AccountServiceConfig } from "../../config.js"

/** Slice of AccountServiceConfig the domain sub-service depends on: contracts + chainId + signer + windows + terms schedules. */
export interface DomainConfig {
  registry: Address
  chainId: bigint
  validityWindowSeconds: number
  reservationLeaseSeconds: number
  reservationHoldSeconds: number
  maxClaimAttempts: number
  /** RegistrationController contract (SignedTerms verifyingContract). Unset disables terms issuance. */
  registrationController?: Address
  /** OxideAccountFactory `/domain/account` predicts against. Unset makes that route answer 503. */
  accountFactory?: Address
  /** Standard schedule SignedTerms quotes once the reduced cap is spent. */
  registrationFee: bigint
  registrationMin: bigint
  /** Addresses whose CampaignStatus attestations unlock the reduced schedule. */
  campaignAttesters: Address[]
  /** Reduced schedule, issued only against a valid attestation (0/0 = fully free). */
  waivedFee: bigint
  waivedMin: bigint
  /** Total reduced-schedule grants ever issued ("first Y names free", env ACCOUNT_FREE_WAIVER_MAX). 0 disables the reduced schedule. */
  reducedTermsMax: number
}

export function domainConfigFrom(config: AccountServiceConfig): DomainConfig {
  return {
    registry: config.registry,
    chainId: config.chainId,
    validityWindowSeconds: config.domainValidityWindowSeconds,
    reservationLeaseSeconds: config.reservationLeaseSeconds,
    reservationHoldSeconds: config.reservationHoldSeconds,
    maxClaimAttempts: config.maxClaimAttempts,
    registrationController: config.registrationController,
    accountFactory: config.accountFactory,
    registrationFee: config.registrationFee,
    registrationMin: config.registrationMin,
    campaignAttesters: config.campaignAttesters,
    waivedFee: config.waivedFee,
    waivedMin: config.waivedMin,
    reducedTermsMax: config.reducedTermsMax,
  }
}
