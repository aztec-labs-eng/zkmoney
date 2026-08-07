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
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { KIND_BY_ADDRESS, KIND_BY_CLASS, KIND_BY_SELF, makeClaimFpcConfig } from "@obsidion/sdk"

import { hashClaimFpcConfig } from "../src/claimFpcConfig.js"

const MAX_FEE = 10n ** 21n
const TOKEN = new Fr(0x7012n)
const PAYLINK_CLASS = new Fr(0x9001n)

function entries(tokenTarget: Fr = TOKEN) {
  return [
    { kind: KIND_BY_ADDRESS, target: tokenTarget, selector: new Fr(0xaan), max_fee: MAX_FEE },
    { kind: KIND_BY_CLASS, target: PAYLINK_CLASS, selector: new Fr(0xbbn), max_fee: MAX_FEE },
    { kind: KIND_BY_SELF, target: Fr.ZERO, selector: new Fr(0xccn), max_fee: MAX_FEE },
  ]
}

function baseConfig(overrides: Record<string, unknown> = {}) {
  return makeClaimFpcConfig({
    domain_owner_pub_key_x_hi: new Fr(1n),
    domain_owner_pub_key_x_lo: new Fr(2n),
    domain_owner_pub_key_y_hi: new Fr(3n),
    domain_owner_pub_key_y_lo: new Fr(4n),
    registry_domain_separator_hi: new Fr(5n),
    registry_domain_separator_lo: new Fr(6n),
    factory_address: new Fr(0xfac0n),
    implementation_address: new Fr(0x11e0n),
    max_daily_tx: 20,
    sipa_broadcaster: AztecAddress.fromFieldUnsafe(new Fr(0xb0adn)),
    sipa_resolver_pub_key_x_lo: new Fr(7n),
    sipa_resolver_pub_key_x_hi: new Fr(8n),
    sipa_resolver_pub_key_y_lo: new Fr(9n),
    sipa_resolver_pub_key_y_hi: new Fr(10n),
    sipa_vkey_hash: new Fr(0x11n),
    refill_period: 86_400n,
    entries: entries(),
    ...overrides,
  } as never)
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

  it("moves when the sponsored token address moves (oxide token redeploy)", () => {
    const rolled = baseConfig({ entries: entries(new Fr(0x7013n)) })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(baseConfig()))
  })

  it("moves when the SIPA broadcaster moves", () => {
    const rolled = baseConfig({
      sipa_broadcaster: AztecAddress.fromFieldUnsafe(new Fr(0xb0aen)),
    })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(baseConfig()))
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

  it("moves when a whitelisted selector changes (renamed contract entrypoint)", () => {
    const rolled = baseConfig({
      entries: entries().map((e, i) => (i === 0 ? { ...e, selector: new Fr(0xacn) } : e)),
    })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(baseConfig()))
  })

  it("moves when the SIPA broadcast entry is dropped (a deployment with SIPA unpinned)", () => {
    const rolled = baseConfig({ entries: entries().filter((e) => e.kind !== KIND_BY_SELF) })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(baseConfig()))
  })

  it("distinguishes a bigint from its decimal string (no lossy coercion)", () => {
    expect(hashClaimFpcConfig(baseConfig({ refill_period: 86_400n }))).not.toBe(
      hashClaimFpcConfig(baseConfig({ refill_period: "86400" as never })),
    )
  })
})
