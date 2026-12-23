/**
 * `hashClaimFpcConfig` is the fingerprint a deploy publishes beside its ClaimFPC's address. It has
 * two failure modes:
 *
 *   - too sensitive: the hash moves for an unchanged config, so two runs of one deploy publish
 *     different fingerprints of the same instance;
 *   - not sensitive enough: an instance with another offer, or one bound to a retired oxide
 *     deployment, passes for the intended one.
 *
 * These cover both: stability across builds and key order, and a case per member of the config and
 * per kind of change to a rail's leaves proving the hash moves with it.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  padClaimFpcRails,
  relayEntry,
  type ClaimFpcConfig,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"

import { hashClaimFpcConfig, type ClaimFpcConfigInputs } from "../src/claimFpcConfig.js"
import {
  TUPLE,
  buildConfig,
  migrationFeature,
  shippedRailsWith,
  surface,
  withLeaves,
} from "./claimFpcHarness.js"

const OTHER_L1_ADDRESS = "0x00000000000000000000000000000000000d0001"
const OTHER_L2_ADDRESS = "0x00000000000000000000000000000000000000000000000000000000007012ab"

let config: ClaimFpcConfig
let base: string

beforeAll(async () => {
  ;({ config } = await buildConfig())
  base = hashClaimFpcConfig(config)
}, 120_000)

/** The hash of the config a deploy builds from `overrides`. */
async function hashOf(overrides: Partial<ClaimFpcConfigInputs>): Promise<string> {
  return hashClaimFpcConfig((await buildConfig(overrides)).config)
}

/** A different value of the same type. */
function moved(value: unknown): unknown {
  if (typeof value === "bigint") return value + 1n
  if (value instanceof Fr) return value.add(Fr.ONE)
  if (value instanceof AztecAddress)
    return AztecAddress.fromFieldUnsafe(value.toField().add(Fr.ONE))
  throw new Error(`the config holds a value this test cannot move: ${String(value)}`)
}

/** `leaves` with the last one, a relay leaf, changed by `change`. */
const withLastLeaf =
  (change: (leaf: ClaimFpcWhitelistEntry) => ClaimFpcWhitelistEntry) =>
  (leaves: ClaimFpcWhitelistEntry[]) =>
    [...leaves.slice(0, -1), change(leaves.at(-1)!)]

describe("hashClaimFpcConfig", { timeout: 60_000 }, () => {
  it("is stable across builds of one deployment", async () => {
    expect(await hashOf({})).toBe(base)
  })

  it("ignores key insertion order (a fingerprint, not a serialization)", () => {
    const forward = config as unknown as Record<string, unknown>
    const shuffled = Object.fromEntries(
      Object.keys(forward)
        .reverse()
        .map((key) => [key, forward[key]]),
    )
    expect(hashClaimFpcConfig(shuffled as never)).toBe(base)
  })

  it("distinguishes a bigint from its decimal string (no lossy coercion)", () => {
    const coerced = { ...config, migration_claim_deadline: `${config.migration_claim_deadline}` }
    expect(hashClaimFpcConfig(coerced as never)).not.toBe(base)
  })

  it("moves when any member of the config beside its rails moves", () => {
    // The relay ledger, the recipient, the deadline, the registry's separator, the name portal, the
    // factory and its implementation, the domain owner's key and the claim secret.
    const members = Object.keys(config).filter((key) => key !== "rails") as Array<
      Exclude<keyof ClaimFpcConfig, "rails">
    >
    expect(members).toEqual(
      expect.arrayContaining(["relay_ledger", "name_portal_recipient", "migration_claim_deadline"]),
    )
    for (const member of members) {
      const changed = { ...config, [member]: moved(config[member]) }
      expect(hashClaimFpcConfig(changed), member).not.toBe(base)
    }
  })

  it("moves when any term, cap, gate or policy root of any rail moves", () => {
    // A rail is the sponsorship offer: who it admits, what they may call and relay, and what they
    // spend. An instance bound to a stale one still answers every entrypoint.
    for (const [railId, rail] of config.rails.entries()) {
      for (const field of Object.keys(rail) as Array<keyof typeof rail>) {
        const rails = config.rails.map((slot, id) =>
          id === railId ? { ...slot, [field]: moved(slot[field]) } : slot,
        )
        expect(hashClaimFpcConfig({ ...config, rails }), `rail ${railId} ${field}`).not.toBe(base)
      }
    }
  })

  it("moves when a rail is dropped or two rails swap", () => {
    const [registration, registered, voucher, migration] = config.rails
    // Rail order is the `rail_id`, so a swap re-points every client's declaration.
    const swapped = [registered!, registration!, voucher!, migration!]
    expect(hashClaimFpcConfig({ ...config, rails: swapped })).not.toBe(base)
    const dropped = padClaimFpcRails([registration!, registered!, voucher!])
    expect(hashClaimFpcConfig({ ...config, rails: dropped })).not.toBe(base)
  })

  it.each([
    [
      "its gas cap moves",
      withLastLeaf((leaf) => ({ ...leaf, max_gas_limit: leaf.max_gas_limit + 1n })),
    ],
    [
      "its selector moves",
      withLastLeaf((leaf) => ({ ...leaf, selector: leaf.selector.add(Fr.ONE) })),
    ],
    ["its target moves", withLastLeaf((leaf) => ({ ...leaf, target: leaf.target.add(Fr.ONE) }))],
    ["it is dropped", (leaves: ClaimFpcWhitelistEntry[]) => leaves.slice(0, -1)],
    [
      "one is added",
      (leaves: ClaimFpcWhitelistEntry[]) => [...leaves, relayEntry(OTHER_L1_ADDRESS, 1, 100_000n)],
    ],
  ])("moves when a rail's leaf changes: %s", async (_change, change) => {
    const rails = shippedRailsWith("registered", (spec) => withLeaves(spec, change))
    expect(await hashOf({ rails })).not.toBe(base)
  })

  it("moves when the manifest moves a contract that a rail relays to", async () => {
    const fields = [
      "registrationSIPAFactory",
      "oxideWithdrawer",
      "entryPoint",
      "fpcFunderFeePool",
    ] as const
    for (const field of fields) {
      const rolled = await surface({ ...TUPLE, [field]: OTHER_L1_ADDRESS })
      expect(await hashOf({ surface: rolled }), field).not.toBe(base)
    }
  })

  it("moves when the manifest moves the relay ledger", async () => {
    const rolled = await surface({ ...TUPLE, relayLedger: OTHER_L2_ADDRESS })
    expect(await hashOf({ surface: rolled })).not.toBe(base)
  })

  it("moves when the manifest migrates another frozen portal", async () => {
    // A migration added after `configure` gets no refund leaf on the live instance.
    const features = [...TUPLE.features, migrationFeature("fea-migusdc", OTHER_L1_ADDRESS)]
    expect(await hashOf({ surface: await surface({ ...TUPLE, features }) })).not.toBe(base)
  })
})
