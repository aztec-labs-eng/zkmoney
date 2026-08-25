import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import type { GroupPayout } from "@obsidion/core/types"
import {
  computeGroupApprovalMessage,
  computePotApprovalMessage,
  derivePotSigningPubkey,
  signGroupProposal,
  verifyGroupSignature,
} from "./potSigning.js"
import {
  MAX_GROUP_PAYOUT_LEGS,
  assertGroupPayoutLegs,
  computeGroupProposalHash,
  groupPayoutFromRosterAmounts,
  groupPayoutToRosterAmounts,
  padGroupPayoutLegs,
  parseGroupSalt,
} from "./processors/GroupPaylinkProcessor.js"

// pnpm test src/services/paylink/groupSigning.test.ts

const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }
const SALT = `0x${"11".repeat(32)}`
const payoutOf = (over: Partial<GroupPayout> = {}): GroupPayout => ({
  recipients: [1, 3],
  amounts: [500n, 250n],
  salt: SALT,
  ...over,
})

describe("group proposal encoding", () => {
  it("canonicalizes legs: sorted by recipient, packed at the front, padded to 10", () => {
    const { recipients, amounts } = padGroupPayoutLegs(
      payoutOf({ recipients: [3, 1], amounts: [250n, 500n] }),
    )
    expect(recipients).toHaveLength(10)
    expect(amounts).toHaveLength(10)
    expect(recipients.slice(0, 4)).toEqual([1, 3, 0, 0])
    expect(amounts.slice(0, 4)).toEqual([500n, 250n, 0n, 0n])
  })

  it("rejects duplicate, out-of-range, zero-amount, and over-wide legs", () => {
    expect(() => padGroupPayoutLegs(payoutOf({ recipients: [1, 1] }))).toThrow(/appears twice/)
    expect(() => padGroupPayoutLegs(payoutOf({ recipients: [1, 10] }))).toThrow(
      /outside the roster/,
    )
    expect(() => padGroupPayoutLegs(payoutOf({ amounts: [500n, 0n] }))).toThrow(/must be positive/)
    const wide = {
      recipients: Array.from({ length: MAX_GROUP_PAYOUT_LEGS + 1 }, (_, i) => i),
      amounts: Array.from({ length: MAX_GROUP_PAYOUT_LEGS + 1 }, () => 1n),
      salt: SALT,
    }
    expect(() => padGroupPayoutLegs(wide)).toThrow(/at most 6 legs/)
  })

  it("mirrors the noir proposal hash: Poseidon2([4815, recipients[10], amounts[10], salt, close])", () => {
    const payout = payoutOf()
    const { recipients, amounts } = padGroupPayoutLegs(payout)
    const expected = poseidon2Hash([
      4815n,
      ...recipients.map((r) => BigInt(r)),
      ...amounts,
      BigInt(SALT),
      0n,
    ])
    expect(computeGroupProposalHash(payout)).toBe(`0x${expected.toString(16).padStart(64, "0")}`)
  })

  it("covers salt and the close flag, so a payout approval cannot execute as a close", () => {
    const base = computeGroupProposalHash(payoutOf())
    expect(computeGroupProposalHash(payoutOf({ salt: `0x${"02".repeat(32)}` }))).not.toBe(base)
    expect(computeGroupProposalHash(payoutOf({ close: true }))).not.toBe(base)
    expect(computeGroupProposalHash(payoutOf({ amounts: [500n, 251n] }))).not.toBe(base)
    expect(computeGroupProposalHash(payoutOf({ recipients: [1, 4] }))).not.toBe(base)
  })

  it("encodes a zero-leg proposal to all zeros, and allows it only for a close", () => {
    const empty = { recipients: [], amounts: [], salt: SALT }
    const { recipients, amounts } = padGroupPayoutLegs(empty)
    expect(recipients).toEqual(Array(10).fill(0))
    expect(amounts).toEqual(Array(10).fill(0n))
    // A drained group must still be closable; an ordinary payout that moves nothing is a no-op.
    expect(() => assertGroupPayoutLegs({ ...empty, close: true })).not.toThrow()
    expect(() => assertGroupPayoutLegs(empty)).toThrow(/at least one leg/)
    expect(() => assertGroupPayoutLegs(payoutOf())).not.toThrow()
    // The close flag still separates the two zero-leg proposals.
    expect(computeGroupProposalHash({ ...empty, close: true })).not.toBe(
      computeGroupProposalHash(empty),
    )
  })

  it("hashes the sparse payout and the roster-ordered wire form identically", () => {
    const payout = payoutOf({ recipients: [3, 1], amounts: [250n, 500n] })
    const rosterAmounts = groupPayoutToRosterAmounts(payout, 5)
    expect(rosterAmounts).toEqual([0n, 500n, 0n, 250n, 0n])
    const rebuilt = groupPayoutFromRosterAmounts(rosterAmounts, payout.salt, payout.close)
    expect(rebuilt.recipients).toEqual([1, 3])
    expect(rebuilt.amounts).toEqual([500n, 250n])
    expect(computeGroupProposalHash(rebuilt)).toBe(computeGroupProposalHash(payout))
  })

  it("rejects a salt that is malformed or beyond the 2^253 mint cap", () => {
    expect(parseGroupSalt(SALT).toBigInt()).toBe(BigInt(SALT))
    expect(() => parseGroupSalt("0x1234")).toThrow(/malformed/)
    expect(() => parseGroupSalt(`0x${"ff".repeat(32)}`)).toThrow(/out of range/)
  })
})

describe("group signatures", () => {
  it("mirrors the noir approval message and stays disjoint from the pot domain", async () => {
    const groupAddress = await AztecAddress.random()
    const proposalHash = computeGroupProposalHash(payoutOf())
    const msg = computeGroupApprovalMessage({ groupAddress, ...CHAIN, proposalHash })
    expect(msg.toBigInt()).toBe(
      poseidon2Hash([
        4816n,
        groupAddress.toBigInt(),
        31337n,
        1n,
        Fr.fromString(proposalHash).toBigInt(),
      ]),
    )
    expect(msg.toBigInt()).not.toBe(
      computePotApprovalMessage({ potAddress: groupAddress, ...CHAIN, proposalHash }).toBigInt(),
    )
  })

  it("signs and verifies; a different group, chain, payout, or key fails", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const groupAddress = await AztecAddress.random()
    const payout = payoutOf()
    const { signature, proposalHash } = await signGroupProposal({
      masterSecret: master,
      groupAddress,
      ...CHAIN,
      payout,
    })
    expect(proposalHash).toBe(computeGroupProposalHash(payout))

    const ok = { pubkey, groupAddress, ...CHAIN, payout, signature }
    expect(await verifyGroupSignature(ok)).toBe(true)
    expect(await verifyGroupSignature({ ...ok, groupAddress: await AztecAddress.random() })).toBe(
      false,
    )
    expect(await verifyGroupSignature({ ...ok, chainId: new Fr(1n) })).toBe(false)
    expect(await verifyGroupSignature({ ...ok, payout: payoutOf({ close: true }) })).toBe(false)
    expect(
      await verifyGroupSignature({ ...ok, pubkey: await derivePotSigningPubkey(Fr.random()) }),
    ).toBe(false)
    expect(await verifyGroupSignature({ ...ok, signature: "0xdeadbeef" })).toBe(false)
  })

  it("verifies a signature against the same proposal given in any leg order", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const groupAddress = await AztecAddress.random()
    const payout = payoutOf({ recipients: [1, 3], amounts: [500n, 250n] })
    const reordered = payoutOf({ recipients: [3, 1], amounts: [250n, 500n] })
    const { signature, proposalHash } = await signGroupProposal({
      masterSecret: master,
      groupAddress,
      ...CHAIN,
      payout,
    })
    expect(computeGroupProposalHash(reordered)).toBe(proposalHash)
    expect(
      await verifyGroupSignature({ pubkey, groupAddress, ...CHAIN, payout: reordered, signature }),
    ).toBe(true)
  })
})
