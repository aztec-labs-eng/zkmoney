import type { Address } from "viem"
import type { AccountServiceConfig } from "../../config.js"

/** Slice of AccountServiceConfig the domain sub-service depends on: Registry + chainId + signer + windows. */
export interface DomainConfig {
  registry: Address
  chainId: bigint
  validityWindowSeconds: number
  reservationLeaseSeconds: number
  maxClaimAttempts: number
  /** Total free-waiver grants ever issued (registration-fee.md Campaign: "first Y names free"). 0 disables. */
  freeWaiverMax: number
}

export function domainConfigFrom(config: AccountServiceConfig): DomainConfig {
  return {
    registry: config.registry,
    chainId: config.chainId,
    validityWindowSeconds: config.domainValidityWindowSeconds,
    reservationLeaseSeconds: config.reservationLeaseSeconds,
    maxClaimAttempts: config.maxClaimAttempts,
    freeWaiverMax: config.freeWaiverMax,
  }
}
