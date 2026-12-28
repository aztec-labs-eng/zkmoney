/**
 * One config literal for suites that boot domain-only services; each suite spreads its own
 * overrides on top, so the next required field is a one-site edit here. No object-level cast:
 * test/** is outside every tsconfig a script runs, so the editor is the only place a missing
 * field surfaces — a cast would silence even that.
 */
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
    depositReceiptLimit: 20,
    depositReceiptHoldSeconds: 172_800,
    rateLimitPepper: TEST_PEPPER,
    acceptedCredentials: ["bootstrap-key"],
    ...over,
  }
}
