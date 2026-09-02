/**
 * The rails' policy entries, built from the real artifacts and the real gas derivation.
 *
 * The per-call shape is off the shipped path (`CLAIM_FPC_POLICY_MODE` is `"open"`), so nothing else
 * would notice it rotting — a renamed contract function, a gas-model drift, or a duplicate leaf
 * would surface only when someone flips the constant, at deploy time, against a real chain. The
 * strict registration rail IS shipped, and what makes it strict is exactly its one leaf and its
 * one-shot allowance, so those are pinned here too.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_CLASS,
  buildClaimFpcPolicy,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  CLAIM_FPC_RAILS,
  CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
  CLAIM_FPC_RAIL_SPONSORED,
  buildClaimFpcPerCallEntries,
  buildClaimFpcRailEntries,
} from "../src/claimFpcConfig.js"

const TOKEN = AztecAddress.fromFieldUnsafe(new Fr(0x7012n))
const BROADCASTER = AztecAddress.fromFieldUnsafe(new Fr(0x51a0n))

async function surface() {
  return {
    token: TOKEN,
    sipa: { broadcaster: BROADCASTER },
    artifacts: {
      token: await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
      paylinkDirect: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
      paylinkEmail: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
      account: await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha),
      sipaBroadcaster: await getSipaBroadcasterArtifact(),
    },
  }
}

const railSpec = (name: string) => {
  const spec = CLAIM_FPC_RAILS.find((rail) => rail.name === name)
  if (!spec) throw new Error(`no shipped rail named ${name}`)
  return spec
}

describe("ClaimFPC per-call policy entries", () => {
  it("prices every sponsorable call from the artifacts and the gas inventory", async () => {
    const entries = await buildClaimFpcPerCallEntries(await surface())

    // Committed calls only: nothing open, and every budget derived (publish_da is the one zero —
    // its DA leg rides the operation entry that pays for it).
    expect(entries.every((e) => e.kind === KIND_BY_ADDRESS || e.kind === KIND_BY_CLASS)).toBe(true)
    expect(entries.some((e) => e.kind === KIND_BY_ANY)).toBe(false)
    expect(entries.filter((e) => e.max_fee === 0n)).toHaveLength(1)
    expect(entries.filter((e) => e.max_fee > 0n).length).toBe(entries.length - 1)

    // The oxide-bound entries name the addresses the deploy pinned, so a roll invalidates them.
    const byAddressTargets = entries
      .filter((e) => e.kind === KIND_BY_ADDRESS)
      .map((e) => e.target.toString())
    expect(new Set(byAddressTargets)).toEqual(
      new Set([TOKEN.toField().toString(), BROADCASTER.toField().toString()]),
    )

    // And they form a valid policy: distinct leaves, u128 budgets, one root.
    const policy = await buildClaimFpcPolicy(entries)
    expect(policy.witnesses).toHaveLength(entries.length)
  })
})

describe("ClaimFPC shipped rails", () => {
  it("gives the registration rail one broadcast_sipa leaf, one use, and no refill", async () => {
    const spec = railSpec(CLAIM_FPC_RAIL_REGISTRATION_BROADCAST)
    expect(spec.maxTx).toBe(1)
    expect(spec.refillPeriod).toBe(0n)

    const entries = await buildClaimFpcRailEntries(spec, await surface())
    const broadcaster = await getSipaBroadcasterArtifact()
    const broadcastSelector = (
      await FunctionSelector.fromNameAndParameters(
        broadcaster.functions.find((f) => f.name === "broadcast_sipa")!.name,
        broadcaster.functions.find((f) => f.name === "broadcast_sipa")!.parameters,
      )
    ).toField()

    expect(entries).toHaveLength(1)
    expect(entries[0]!.kind).toBe(KIND_BY_ADDRESS)
    expect(entries[0]!.target.toString()).toBe(BROADCASTER.toField().toString())
    expect(entries[0]!.selector.toString()).toBe(broadcastSelector.toString())
    // Budgeted at the broadcast's own measured gas — nothing else can ride this rail anyway.
    expect(entries[0]!.max_fee).toBeGreaterThan(0n)
  })

  it("keeps the product's flows on the open rail, with a daily refill", async () => {
    const spec = railSpec(CLAIM_FPC_RAIL_SPONSORED)
    expect(spec.refillPeriod).toBe(86400n)
    expect(spec.maxTx).toBeGreaterThan(1)

    const entries = await buildClaimFpcRailEntries(spec, await surface())
    expect(entries).toHaveLength(1)
    expect(entries[0]!.kind).toBe(KIND_BY_ANY)
  })

  it("orders the rails so a client resolving a name gets a stable id", () => {
    expect(CLAIM_FPC_RAILS.map((rail) => rail.name)).toEqual([
      CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
      CLAIM_FPC_RAIL_SPONSORED,
    ])
  })
})
