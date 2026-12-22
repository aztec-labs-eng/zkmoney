import type { Address, Hex } from "viem"

import type { AccountServiceConfig } from "../../src/config.js"

export const TEST_PEPPER = "test-pepper"

export function domainOnlyConfig(over: Partial<AccountServiceConfig> = {}): AccountServiceConfig {
  return {
    port: 0,
    enabledServices: ["domain"],
    IS_TEST_MODE: true,
    trustedProxyToken: "",
    freeze: false,
    chainId: 31337n,
    registry: `0x${"11".repeat(20)}` as Address,
    domainOwnerPrivateKey: `0x${"77".repeat(32)}` as Hex,
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    reservationHoldSeconds: 604_800,
    maxClaimAttempts: 5,
    registrationFee: 0n,
    registrationMin: 0n,
    registrationSweepFee: 0n,
    earnedFee: 0n,
    earnedMin: 0n,
    earnedTagMax: 0,
    rateLimitPepper: TEST_PEPPER,
    acceptedCredentials: ["bootstrap-key"],
    ...over,
  }
}
