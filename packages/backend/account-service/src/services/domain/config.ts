import type { Address } from "viem"
import type { AccountServiceConfig } from "../../config.js"

/**
 * Slice of AccountServiceConfig the domain sub-service depends on. Keeping it
 * self-contained (Registry + chainId + signer + windows, no bundler/paymaster
 * reference) is what makes the domain-signer standalone on the a2 path (plan D3).
 */
export interface DomainConfig {
  registry: Address
  chainId: bigint
  validityWindowSeconds: number
  reservationLeaseSeconds: number
  maxClaimAttempts: number
}

export function domainConfigFrom(config: AccountServiceConfig): DomainConfig {
  return {
    registry: config.registry,
    chainId: config.chainId,
    validityWindowSeconds: config.domainValidityWindowSeconds,
    reservationLeaseSeconds: config.reservationLeaseSeconds,
    maxClaimAttempts: config.maxClaimAttempts,
  }
}
