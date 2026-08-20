/**
 * `hashClaimFpcConfig` is what decides whether an already-deployed ClaimFPC gets left alone, so it
 * has two failure modes and both are expensive:
 *
 *   - too sensitive (the hash moves for an unchanged config) redeploys the FPC on every run. That
 *     is not merely wasteful: a user's `SubscriptionNote` is held against one FPC address, so a
 *     gratuitous redeploy strands every existing subscription.
 *   - not sensitive enough leaves a live FPC bound to a retired oxide deployment, which is the
 *     silent failure the fingerprint exists to end.
 *
 * These cover both directions: stability across calls and key order, and one case per
 * deployment-coupled input proving the hash actually moves when that input does.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"

import { hashClaimFpcConfig } from "../src/claimFpcConfig.js"

function baseConfig(overrides: Record<string, unknown> = {}) {
  return {
    domain_owner_pub_key_x_hi: new Fr(1n),
    domain_owner_pub_key_x_lo: new Fr(2n),
    domain_owner_pub_key_y_hi: new Fr(3n),
    domain_owner_pub_key_y_lo: new Fr(4n),
    registry_domain_separator_hi: new Fr(5n),
    registry_domain_separator_lo: new Fr(6n),
    factory_address: new Fr(0xfac0n),
    implementation_address: new Fr(0x11e0n),
    max_daily_tx: 20,
    refill_period: 86_400n,
    max_fee_per_da_gas: 10n ** 13n,
    max_fee_per_l2_gas: 10n ** 13n,
    max_batch_da_gas: 16_000,
    max_batch_l2_gas: 2_000_000,
    claim_secret: new Fr(0x5ecn),
    ...overrides,
  } as never
}

describe("hashClaimFpcConfig", () => {
  it("is stable across calls on an unchanged config", () => {
    expect(hashClaimFpcConfig(baseConfig())).toBe(hashClaimFpcConfig(baseConfig()))
  })

  it("ignores key insertion order (a fingerprint, not a serialization)", () => {
    const forward = baseConfig() as unknown as Record<string, unknown>
    const shuffled = Object.fromEntries(
      Object.keys(forward)
        .reverse()
        .map((key) => [key, forward[key]]),
    )
    expect(hashClaimFpcConfig(shuffled as never)).toBe(hashClaimFpcConfig(forward as never))
  })

  it("moves when the registry EIP-712 domain separator moves (registry redeploy)", () => {
    const rolled = baseConfig({ registry_domain_separator_lo: new Fr(0x60n) })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(baseConfig()))
  })

  it("moves when the account factory or its clone implementation moves", () => {
    expect(hashClaimFpcConfig(baseConfig({ factory_address: new Fr(0xfac1n) }))).not.toBe(
      hashClaimFpcConfig(baseConfig()),
    )
    expect(hashClaimFpcConfig(baseConfig({ implementation_address: new Fr(0x11e1n) }))).not.toBe(
      hashClaimFpcConfig(baseConfig()),
    )
  })

  it("moves when a batch cap or fee ceiling moves (a spend brake retuned)", () => {
    expect(hashClaimFpcConfig(baseConfig({ max_batch_l2_gas: 3_000_000 }))).not.toBe(
      hashClaimFpcConfig(baseConfig()),
    )
    expect(hashClaimFpcConfig(baseConfig({ max_fee_per_l2_gas: 10n ** 14n }))).not.toBe(
      hashClaimFpcConfig(baseConfig()),
    )
  })

  it("distinguishes a bigint from its decimal string (no lossy coercion)", () => {
    expect(hashClaimFpcConfig(baseConfig({ refill_period: 86_400n }))).not.toBe(
      hashClaimFpcConfig(baseConfig({ refill_period: "86400" as never })),
    )
  })
})
