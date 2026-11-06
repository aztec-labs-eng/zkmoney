import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  POT_MAX_MEMBERS,
  POT_MAX_INVITES,
  POT_MAX_PAYMENTS,
  potApprovalMet,
  potApprovers,
  potConfigArgs,
  potLinkInvitee,
  potProposalArgs,
  potProposalHash,
  potRefund,
  potRoster,
  potInvitesArgs,
  potInvitesHash,
} from "../../../src/services/pot/potRules.js"
import type { PotProposal } from "../../../src/services/pot/potRules.js"

// The vectors `pot/lib`'s Noir tests pin (config.nr, proposal.nr).
const INVITES_VECTOR = "0x19cee9273aec75b3f3234e665de5c338b93e353f822d25eb1859a07a5f79f832"
const LINK_VECTOR = "0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0"
const PROPOSAL_VECTOR = "0x28b328474ae5d1f53324f9dddabec2905f89b7fc6ddecb224920b5ea18ff4a1a"

const address = (n: bigint) => AztecAddress.fromBigIntUnsafe(n)

const fourInvites = [0, 1, 2, 3].map((i) => new Fr(0x100n + BigInt(i)))

describe("pot rules", () => {
  it("matches the contract's invites and link invitee hashes, and maps the config for `open`", async () => {
    const invitesHash = await potInvitesHash(fourInvites)
    expect(invitesHash.toString()).toBe(INVITES_VECTOR)
    expect((await potLinkInvitee(new Fr(7n))).toString()).toBe(LINK_VECTOR)
    const config = {
      creator: address(0xa11cen),
      token: address(0x70cn),
      minContribution: 20n,
      threshold: 2,
      maxMembers: 5,
      expiresAt: 1_800_000_000n,
      invitesHash,
    }
    expect(potConfigArgs(config)).toEqual({
      creator: config.creator,
      token: config.token,
      min_contribution: 20n,
      threshold: 2,
      max_members: 5,
      expires_at: 1_800_000_000n,
      invites_hash: invitesHash,
    })
  })

  it("matches the contract's proposal hash and pads the payments", async () => {
    // Pay 0xba5 7, close.
    const proposal: PotProposal = {
      salt: new Fr(1n),
      validUntil: 1_800_000_000n,
      close: true,
      payments: [{ recipient: address(0xba5n), amount: 7n }],
    }
    const args = potProposalArgs(proposal)
    expect(args.payments).toHaveLength(POT_MAX_PAYMENTS)
    expect(args.payments[1]).toEqual({ recipient: AztecAddress.ZERO, amount: 0n })
    expect((await potProposalHash(args)).toString()).toBe(PROPOSAL_VECTOR)
    const tooMany = {
      ...proposal,
      payments: Array(POT_MAX_PAYMENTS + 1).fill(proposal.payments[0]),
    }
    expect(() => potProposalArgs(tooMany)).toThrow("at most 2 payments")
  })

  it("refunds the floor of each part, as `pot/lib`'s shares tests pin", () => {
    expect(potRefund(20n, 60n, 50n)).toBe(16n)
    expect(potRefund(20n, 40n, 34n)).toBe(17n)
    expect(potRefund(20n, 20n, 17n)).toBe(17n)
    const max = 1n << 120n
    expect(potRefund(max - 1n, max, max - 1n)).toBe(max - 2n)
    expect(() => potRefund(4n, 3n, 10n)).toThrow()
    expect(() => potRefund(0n, 0n, 10n)).toThrow()
  })

  it("pads invites to the contract's width and refuses more", () => {
    const invites = potInvitesArgs(fourInvites)
    expect(invites).toHaveLength(POT_MAX_INVITES)
    expect(invites[4]).toEqual(Fr.ZERO)
    const tooMany = Array.from({ length: POT_MAX_INVITES + 1 }, () => fourInvites[0])
    expect(() => potInvitesArgs(tooMany)).toThrow("at most 10 invites")
  })

  it("orders and pads approvers", () => {
    const approvers = potApprovers([address(9n), address(3n)])
    expect(approvers.slice(0, 3).map((a) => a.toBigInt())).toEqual([3n, 9n, 0n])
    expect(approvers).toHaveLength(POT_MAX_MEMBERS)
  })

  it("takes the threshold, however many have joined", () => {
    expect(potApprovalMet(2, 2)).toBe(true)
    expect(potApprovalMet(1, 2)).toBe(false)
    expect(potApprovalMet(3, 3)).toBe(true)
  })

  it("lists the creator, then each invite's member", () => {
    const creator = address(1n)
    const roster = potRoster(creator, fourInvites, [
      { account: address(7n), invitee: fourInvites[2] },
      { account: creator, invitee: Fr.ZERO },
      { account: address(5n), invitee: fourInvites[0] },
    ])
    expect(roster.map((a) => a.toBigInt())).toEqual([1n, 5n, 0n, 7n, 0n, 0n, 0n, 0n, 0n, 0n, 0n])
    expect(() =>
      potRoster(creator, fourInvites, [{ account: address(5n), invitee: new Fr(9n) }]),
    ).toThrow("does not list")
    expect(() =>
      potRoster(creator, fourInvites, [
        { account: address(5n), invitee: fourInvites[0] },
        { account: address(6n), invitee: fourInvites[0] },
      ]),
    ).toThrow("two members hold one invite")
  })
})
