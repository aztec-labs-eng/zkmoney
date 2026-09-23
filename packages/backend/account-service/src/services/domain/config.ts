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
  /** The deployed RegistrationSIPA's sweep fee: the floor every signed fee must clear. */
  registrationSweepFee: bigint
  /** Earned-tag schedule: the relayer fee plus a positive opening balance, for entitled subjects. */
  earnedFee: bigint
  earnedMin: bigint
  /** What a golden ticket buys out of the same cap: the relayer fee and, by default, no opening minimum. */
  ticketFee: bigint
  ticketMin: bigint
  /** Total reduced-schedule grants ever issued, earned tags and tickets together ("first Y names free", env ACCOUNT_FREE_WAIVER_MAX). 0 disables both. */
  earnedTagMax: number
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
    registrationSweepFee: config.registrationSweepFee,
    earnedFee: config.earnedFee,
    earnedMin: config.earnedMin,
    ticketFee: config.ticketFee,
    ticketMin: config.ticketMin,
    earnedTagMax: config.earnedTagMax,
  }
}
