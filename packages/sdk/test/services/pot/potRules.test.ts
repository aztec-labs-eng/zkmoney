import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  POT_MAX_MEMBERS,
  potApprovers,
  potConfigArgs,
  potConfigOf,
  potLinkInvitee,
  potMembers,
  potProposalArgs,
  potProposalHash,
  potProposals,
  potRefund,
  potInvitesArgs,
  potTagField,
  potTagOf,
} from "../../../src/services/pot/potRules.js"
import type { PotProposal, PotProposedEvent } from "../../../src/services/pot/potRules.js"

// The vectors `pot/lib`'s Noir tests pin (config.nr, proposal.nr).
const LINK_VECTOR = "0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0"
const PROPOSAL_VECTOR = "0x0d001e250cd22c85b2b794a42cf03ced9bcfa98dce0864149543c226eaf3adc9"

const address = (n: bigint) => AztecAddress.fromBigIntUnsafe(n)

const fourInvites = [0, 1, 2, 3].map((i) => new Fr(0x100n + BigInt(i)))

describe("pot rules", () => {
  it("matches the contract's link invitee hash, and maps the config both ways", async () => {
    expect((await potLinkInvitee(new Fr(7n))).toString()).toBe(LINK_VECTOR)
    const config = {
      token: address(0x70cn),
      transferCap: 1000n,
      minContribution: 20n,
      threshold: 2,
      maxMembers: 5,
      expiresAt: 1_800_000_000n,
    }
    expect(potConfigArgs(config)).toEqual({
      token: config.token,
      transfer_cap: 1000n,
      min_contribution: 20n,
      threshold: 2,
      max_members: 5,
      expires_at: 1_800_000_000n,
    })
    expect(potConfigOf({ ...potConfigArgs(config), threshold: 2n, max_members: 5n })).toEqual(
      config,
    )
  })

  it("matches the contract's proposal hash", async () => {
    // Pay 0xba5 7.
    const proposal: PotProposal = {
      salt: new Fr(1n),
      validUntil: 1_800_000_000n,
      recipient: address(0xba5n),
      amount: 7n,
    }
    const args = potProposalArgs(proposal)
    expect(args).toEqual({
      salt: proposal.salt,
      valid_until: 1_800_000_000n,
      recipient: proposal.recipient,
      amount: 7n,
    })
    expect((await potProposalHash(args)).toString()).toBe(PROPOSAL_VECTOR)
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
    expect(invites).toHaveLength(POT_MAX_MEMBERS)
    expect(invites[4]).toEqual(Fr.ZERO)
    const tooMany = Array.from({ length: POT_MAX_MEMBERS + 1 }, () => fourInvites[0])
    expect(() => potInvitesArgs(tooMany)).toThrow("at most 8 invites")
  })

  it("orders and pads approvers", () => {
    const approvers = potApprovers([address(9n), address(3n)])
    expect(approvers.slice(0, 3).map((a) => a.toBigInt())).toEqual([3n, 9n, 0n])
    expect(approvers).toHaveLength(POT_MAX_MEMBERS)
  })

  it("round-trips a tag through the field `join` takes, and reads no tag from zero", () => {
    expect(potTagOf(potTagField("alice-1"))).toBe("alice-1")
    expect(potTagField(undefined).isZero()).toBe(true)
    expect(potTagOf(Fr.ZERO)).toBeUndefined()
  })

  it("seats one member per claimed invite, in invite order, with the tag its join claims", () => {
    const [alice, bob] = [address(0xa1n), address(0xb0bn)]
    const members = potMembers(
      [...fourInvites, Fr.ZERO],
      [{ account: bob, shares: 0n }, undefined, { account: alice, shares: 5n }, undefined],
      [{ account: alice, amount: 5n, tag: potTagField("alice").toBigInt() }],
    )
    expect(members).toEqual([
      { invitee: fourInvites[0], account: bob, shares: 0n, tag: undefined },
      { invitee: fourInvites[2], account: alice, shares: 5n, tag: "alice" },
    ])
  })
})

describe("pot proposals", () => {
  const EXPIRES_AT = 1_000n
  const proposed = (
    hash: bigint,
    validUntil: bigint,
    proposer = address(1n),
  ): PotProposedEvent => ({
    proposal_hash: hash,
    proposer,
    salt: 7n,
    valid_until: validUntil,
    recipient: address(0xba5n),
    amount: 4n,
  })

  it("keeps each proposal once, the first copy found", () => {
    const seen = potProposals(
      [proposed(1n, 900n), proposed(1n, 900n, address(2n)), proposed(2n, 900n)],
      [],
      500n,
      EXPIRES_AT,
    )
    expect(seen.map(({ hash, proposer }) => [hash.toBigInt(), proposer.toBigInt()])).toEqual([
      [1n, 1n],
      [2n, 1n],
    ])
  })

  it.each([
    ["one that can still run", 900n, [], 500n, true],
    ["one that ran", 900n, [1n], 500n, false],
    ["one past its validUntil", 900n, [], 900n, false],
    ["one whose pot has expired", 2_000n, [], EXPIRES_AT, false],
  ])("marks live only %s", (_, validUntil, executed, anchorTime, live) => {
    const [seen] = potProposals([proposed(1n, validUntil)], executed, anchorTime, EXPIRES_AT)
    expect(seen!.live).toBe(live)
    expect(seen!.executed).toBe(executed.length > 0)
  })
})
