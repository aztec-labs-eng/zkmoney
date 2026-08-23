/**
 * The per-call policy builder is off the shipped path (`CLAIM_FPC_POLICY_MODE` is `"open"`), so
 * nothing else would notice it rotting — a renamed contract function, a gas-model drift, or a
 * duplicate leaf would surface only when someone flips the constant, at deploy time, against a real
 * chain. This builds the entries from the real artifacts and the real gas derivation instead.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_CLASS,
  buildClaimFpcPolicy,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import { buildClaimFpcPerCallEntries } from "../src/claimFpcConfig.js"

const TOKEN = AztecAddress.fromFieldUnsafe(new Fr(0x7012n))
const BROADCASTER = AztecAddress.fromFieldUnsafe(new Fr(0x51a0n))

describe("ClaimFPC per-call policy entries", () => {
  it("prices every sponsorable call from the artifacts and the gas inventory", async () => {
    const entries = await buildClaimFpcPerCallEntries({
      token: TOKEN,
      sipa: { broadcaster: BROADCASTER },
      artifacts: {
        token: await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken),
        paylinkDirect: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
        paylinkEmail: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
        account: await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha),
        sipaBroadcaster: await getSipaBroadcasterArtifact(),
      },
    })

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
