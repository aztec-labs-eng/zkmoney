import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  POT_LINK_INVITE,
  POT_MAX_MEMBERS,
  POT_MAX_INVITES,
  POT_TAG_INVITE,
  potApprovalMet,
  potApprovers,
  potConfigArgs,
  potConfigHash,
  potLinkInvitee,
  potProposalArgs,
  potProposalHash,
  potInvitesArgs,
  potInvitesHash,
  potLinkInvite,
  potTagInvite,
} from "../../../src/services/pot/potRules.js"
import type { PotProposal, PotInvite } from "../../../src/services/pot/potRules.js"

// The vectors `pot/lib`'s Noir tests pin (config.nr, proposal.nr).
const INVITES_VECTOR = "0x1ba9aaecb76d0243eace4fae02e013c9f4161241ca412038b174f33682bc7f60"
const LINK_VECTOR = "0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0"
const CONFIG_VECTOR = "0x2ac14b589860d60b48fe2ec774d4645dcb49b83dfa57352d03528e1b5f974634"
const PROPOSAL_VECTOR = "0x1e075b317c6dfdbb42388844f482992a100e661dd7e074a03fd9d77e14092b6d"

const address = (n: bigint) => AztecAddress.fromBigIntUnsafe(n)

const fourInvites: PotInvite[] = [0, 1, 2, 3].map((i) => ({
  kind: POT_TAG_INVITE,
  invitee: new Fr(0x100n + BigInt(i)),
  label: new Fr(0x200n + BigInt(i)),
}))

describe("pot rules", () => {
  it("matches the contract's invites, link invitee and config hashes, and maps the config for `open`", async () => {
    const invitesHash = await potInvitesHash(fourInvites)
    expect(invitesHash.toString()).toBe(INVITES_VECTOR)
    expect((await potLinkInvitee(new Fr(7n))).toString()).toBe(LINK_VECTOR)
    const config = {
      creator: address(0xa11cen),
      token: address(0x70cn),
      minContribution: 20n,
      threshold: 2,
      maxMembers: 5,
      refundAt: 1_800_000_000n,
      invitesHash,
    }
    expect((await potConfigHash(config)).toString()).toBe(CONFIG_VECTOR)
    expect(potConfigArgs(config)).toEqual({
      creator: config.creator,
      token: config.token,
      min_contribution: 20n,
      threshold: 2,
      max_members: 5,
      refund_at: 1_800_000_000n,
      invites_hash: invitesHash,
    })
  })

  it("matches the contract's proposal hash, whatever order the changes come in", async () => {
    // A +25 -7, B -5, C -20, pay 0xba5 7, close.
    const proposal: PotProposal = {
      salt: new Fr(1n),
      validUntil: 1_800_000_000n,
      close: true,
      changes: [
        { account: address(0xcn), credit: 0n, debit: 20n },
        { account: address(0xan), credit: 25n, debit: 7n },
        { account: address(0xbn), credit: 0n, debit: 5n },
      ],
      payments: [{ recipient: address(0xba5n), amount: 7n }],
    }
    const args = potProposalArgs(proposal)
    expect(args.changes.slice(0, 3).map((c) => c.account.toBigInt())).toEqual([0xan, 0xbn, 0xcn])
    expect(args.changes).toHaveLength(POT_MAX_MEMBERS)
    expect(args.payments).toHaveLength(2)
    expect((await potProposalHash(args)).toString()).toBe(PROPOSAL_VECTOR)
  })

  it("pads invites to the contract's width and refuses more", () => {
    const invites = potInvitesArgs(fourInvites)
    expect(invites).toHaveLength(POT_MAX_INVITES)
    expect(invites[4]).toEqual({ kind: 0, invitee: Fr.ZERO, label: Fr.ZERO })
    const tooMany = Array.from({ length: POT_MAX_INVITES + 1 }, () => fourInvites[0])
    expect(() => potInvitesArgs(tooMany)).toThrow("at most 15 invites")
  })

  it("builds each kind of invite as the contract does", async () => {
    expect(potTagInvite(address(0xb0bn), new Fr(0x626f62n))).toEqual({
      kind: POT_TAG_INVITE,
      invitee: new Fr(0xb0bn),
      label: new Fr(0x626f62n),
    })
    const link = await potLinkInvite(new Fr(7n), new Fr(0x4d6f6dn))
    expect(link.kind).toBe(POT_LINK_INVITE)
    expect(link.invitee.toString()).toBe(LINK_VECTOR)
  })

  it("orders and pads approvers", () => {
    const approvers = potApprovers([address(9n), address(3n)])
    expect(approvers.slice(0, 3).map((a) => a.toBigInt())).toEqual([3n, 9n, 0n])
    expect(approvers).toHaveLength(POT_MAX_MEMBERS)
  })

  it("takes the threshold at quorum and everyone before it", () => {
    expect(potApprovalMet(2, 2, 5)).toBe(true)
    expect(potApprovalMet(1, 2, 5)).toBe(false)
    expect(potApprovalMet(2, 3, 2)).toBe(true)
    expect(potApprovalMet(1, 3, 2)).toBe(false)
    expect(potApprovalMet(1, 2, 1)).toBe(true)
  })
})
