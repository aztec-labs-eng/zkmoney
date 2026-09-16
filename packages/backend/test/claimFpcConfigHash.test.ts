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
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  buildClaimFpcPolicy,
  padClaimFpcRails,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"

import { hashClaimFpcConfig, hashDecodedClaimFpcConfig } from "../src/claimFpcConfig.js"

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

/** Two synthetic rails, differing in policy and allowance — enough for the hash to tell them apart. */
const STRICT_GATE = new Fr(0xa1n)
const OPEN_GATE = new Fr(0xa2n)

async function rails(policyEntries: ClaimFpcWhitelistEntry[] = entries()) {
  const strict = await buildClaimFpcPolicy([policyEntries[0]!])
  const open = await buildClaimFpcPolicy(policyEntries)
  return padClaimFpcRails([
    { gate_selector: STRICT_GATE, policy_root: strict.root, max_tx: 1, refill_period: 0n },
    { gate_selector: OPEN_GATE, policy_root: open.root, max_tx: 20, refill_period: 86_400n },
  ])
}

async function baseConfig(
  overrides: Record<string, unknown> = {},
  policyEntries: ClaimFpcWhitelistEntry[] = entries(),
) {
  return {
    domain_owner_pub_key_x_hi: new Fr(1n),
    domain_owner_pub_key_x_lo: new Fr(2n),
    domain_owner_pub_key_y_hi: new Fr(3n),
    domain_owner_pub_key_y_lo: new Fr(4n),
    registry_domain_separator_hi: new Fr(5n),
    registry_domain_separator_lo: new Fr(6n),
    factory_address: new Fr(0xfac0n),
    implementation_address: new Fr(0x11e0n),
    name_portal_address: new Fr(0x9e61n),
    max_fee_per_da_gas: 10n ** 13n,
    max_fee_per_l2_gas: 10n ** 13n,
    rails: await rails(policyEntries),
    claim_secret: new Fr(0x5ecn),
    ...overrides,
  } as never
}

/** The same config with one field of one rail moved. */
async function withRailChange(railId: number, change: Record<string, unknown>) {
  const configured = await rails()
  configured[railId] = { ...configured[railId]!, ...change } as never
  return baseConfig({ rails: configured })
}

describe("hashClaimFpcConfig", () => {
  it("is stable across calls on an unchanged config", async () => {
    expect(hashClaimFpcConfig(await baseConfig())).toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("ignores key insertion order (a fingerprint, not a serialization)", async () => {
    const forward = (await baseConfig()) as unknown as Record<string, unknown>
    const shuffled = Object.fromEntries(
      Object.keys(forward)
        .reverse()
        .map((key) => [key, forward[key]]),
    )
    expect(hashClaimFpcConfig(shuffled as never)).toBe(hashClaimFpcConfig(forward as never))
  })

  it("moves when the sponsored token address moves (oxide token redeploy)", async () => {
    const rolled = await baseConfig({}, entries(new Fr(0x7013n)))
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("moves when the registry EIP-712 domain separator moves (registry redeploy)", async () => {
    const rolled = await baseConfig({ registry_domain_separator_lo: new Fr(0x60n) })
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("moves when the name portal moves (the registration gate's accepted sender)", async () => {
    // A stale sender makes the registration rail unreachable: no message from the live portal can
    // ever be consumed, and the FPC still looks correct by address.
    expect(hashClaimFpcConfig(await baseConfig({ name_portal_address: new Fr(0x9e62n) }))).not.toBe(
      hashClaimFpcConfig(await baseConfig()),
    )
  })

  it("moves when the account factory or its clone implementation moves", async () => {
    expect(hashClaimFpcConfig(await baseConfig({ factory_address: new Fr(0xfac1n) }))).not.toBe(
      hashClaimFpcConfig(await baseConfig()),
    )
    expect(
      hashClaimFpcConfig(await baseConfig({ implementation_address: new Fr(0x11e1n) })),
    ).not.toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("moves when a policy selector changes (renamed contract entrypoint)", async () => {
    const rolled = await baseConfig(
      {},
      entries().map((e, i) => (i === 0 ? { ...e, selector: new Fr(0xacn) } : e)),
    )
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("moves when a policy entry is dropped (a capability unpinned)", async () => {
    const rolled = await baseConfig(
      {},
      entries().filter((e) => e.kind !== KIND_BY_SELF),
    )
    expect(hashClaimFpcConfig(rolled)).not.toBe(hashClaimFpcConfig(await baseConfig()))
  })

  it("moves when any field of any rail moves", async () => {
    // A rail IS the sponsorship offer: its gate, its policy, its allowance and its refill window.
    // A live FPC bound to a stale one is the silent failure this fingerprint exists to end.
    const base = hashClaimFpcConfig(await baseConfig())
    for (const [railId, change] of [
      [0, { gate_selector: new Fr(0xa9n) }],
      [0, { policy_root: new Fr(0xb9n) }],
      [0, { max_tx: 2 }],
      [0, { refill_period: 86_400n }],
      [1, { gate_selector: new Fr(0xa9n) }],
      [1, { policy_root: new Fr(0xb9n) }],
      [1, { max_tx: 21 }],
      [1, { refill_period: 3_600n }],
    ] as const) {
      expect(
        hashClaimFpcConfig(await withRailChange(railId, change)),
        `rail ${railId} ${Object.keys(change)[0]}`,
      ).not.toBe(base)
    }
  })

  it("moves when a rail is added, dropped, or reordered", async () => {
    const base = hashClaimFpcConfig(await baseConfig())
    const configured = await rails()
    const [strict, open] = [configured[0]!, configured[1]!]

    // Rail order is the rail_id, so swapping two rails re-points every client declaration.
    expect(
      hashClaimFpcConfig(await baseConfig({ rails: padClaimFpcRails([open, strict]) })),
    ).not.toBe(base)
    expect(hashClaimFpcConfig(await baseConfig({ rails: padClaimFpcRails([strict]) }))).not.toBe(
      base,
    )
  })

  it("distinguishes a bigint from its decimal string (no lossy coercion)", async () => {
    expect(hashClaimFpcConfig(await withRailChange(1, { refill_period: 86_400n }))).not.toBe(
      hashClaimFpcConfig(await withRailChange(1, { refill_period: "86400" as never })),
    )
  })
})

describe("decoded ClaimFPC config", () => {
  it("matches the published constructor hash and detects immutable drift", async () => {
    const original = await baseConfig()
    const decode = (value: any): any =>
      value instanceof Fr
        ? value.toBigInt()
        : Array.isArray(value)
        ? value.map(decode)
        : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)]))
        : typeof value === "number"
        ? BigInt(value)
        : value
    const decoded = decode(original)
    expect(hashDecodedClaimFpcConfig(decoded)).toBe(hashClaimFpcConfig(original))
    decoded.factory_address += 1n
    expect(hashDecodedClaimFpcConfig(decoded)).not.toBe(hashClaimFpcConfig(original))
  })
})
