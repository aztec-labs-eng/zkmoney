import type { Address } from "viem"
import type { AccountServiceConfig } from "../../config.js"

export interface DomainConfig {
  registry: Address
  chainId: bigint
  validityWindowSeconds: number
  reservationLeaseSeconds: number
  reservationHoldSeconds: number
  maxClaimAttempts: number
  registrationController?: Address
  accountFactory?: Address
  ensDomain?: string
  registrationFee: bigint
  registrationMin: bigint
  registrationSweepFee: bigint
  earnedFee: bigint
  earnedMin: bigint
  ticketFee: bigint
  ticketMin: bigint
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
    ensDomain: config.ensDomain,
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
