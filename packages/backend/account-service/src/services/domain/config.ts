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
  /** Reduced schedule, issued only to a subject holding an entitlement. The fee must clear
   * `registrationSweepFee`; the minimum may be 0. */
  waivedFee: bigint
  waivedMin: bigint
  /** The relayer's cut of a registration sweep: the floor any signed fee must reach. */
  registrationSweepFee: bigint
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
    waivedFee: config.waivedFee,
    waivedMin: config.waivedMin,
    registrationSweepFee: config.registrationSweepFee,
    reducedTermsMax: config.reducedTermsMax,
  }
}
