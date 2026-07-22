import type { Address } from "viem"
import { GRANT_DEADLINE_MARGIN_SECONDS, type AccountServiceConfig } from "../../config.js"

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
  /**
   * An issued claim with less remaining than this is refreshed instead of replayed, so a resumed
   * onboarding can always obtain a sponsorship grant that dies before the claim's deadline.
   * Derived from the paymaster window + margin (a config value, so the domain signer stays
   * standalone — no paymaster service reference).
   */
  refreshThresholdSeconds: number
}

export function domainConfigFrom(config: AccountServiceConfig): DomainConfig {
  return {
    registry: config.registry,
    chainId: config.chainId,
    validityWindowSeconds: config.domainValidityWindowSeconds,
    reservationLeaseSeconds: config.reservationLeaseSeconds,
    maxClaimAttempts: config.maxClaimAttempts,
    refreshThresholdSeconds: config.paymasterValidityWindowSeconds + GRANT_DEADLINE_MARGIN_SECONDS,
  }
}
