import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  POT_MAX_MEMBERS,
  POT_MAX_ROWS,
  potApprovalMet,
  potApprovers,
  potConfigArgs,
  potConfigHash,
  potLinkInvitee,
  potProposalArgs,
  potProposalHash,
  potRowArrays,
  potRowsHash,
} from "../../../src/services/pot/potRules.js"
import type { PotProposal, PotRow } from "../../../src/services/pot/potRules.js"

// The vectors `pot/lib`'s Noir tests pin (config.nr, proposal.nr).
const ROWS_VECTOR = "0x114d06b934cb6588e640b7255a1efa6f289708816ff66ced0c891da004895ea1"
const INVITE_VECTOR = "0x086c08beff3251d000343d05b54b723a59551d69359ebf261f474558f8a7fa35"
const CONFIG_VECTOR = "0x2cee395e7b92559e4a596c897d2b025e94463ee11f70a8ed7d570568fe378fc0"
const PROPOSAL_VECTOR = "0x1e075b317c6dfdbb42388844f482992a100e661dd7e074a03fd9d77e14092b6d"

const address = (n: bigint) => AztecAddress.fromBigIntUnsafe(n)

const fourRows: PotRow[] = [0, 1, 2, 3].map((i) => ({
  invitee: new Fr(0x100n + BigInt(i)),
  label: new Fr(0x200n + BigInt(i)),
}))

describe("pot rules", () => {
  it("matches the contract's rows, invite and config hashes, and maps the config for `open`", async () => {
    const rowsHash = await potRowsHash(fourRows)
    expect(rowsHash.toString()).toBe(ROWS_VECTOR)
    expect((await potLinkInvitee(new Fr(7n))).toString()).toBe(INVITE_VECTOR)
    const config = {
      creator: address(0xa11cen),
      token: address(0x70cn),
      minContribution: 20n,
      threshold: 2,
      maxMembers: 5,
      refundAt: 1_800_000_000n,
      rowsHash,
    }
    expect((await potConfigHash(config)).toString()).toBe(CONFIG_VECTOR)
    expect(potConfigArgs(config)).toEqual({
      creator: config.creator,
      token: config.token,
      min_contribution: 20n,
      threshold: 2,
      max_members: 5,
      refund_at: 1_800_000_000n,
      rows_hash: rowsHash,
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

  it("pads rows to the contract's width and refuses more", () => {
    const { invitees, labels } = potRowArrays(fourRows)
    expect(invitees).toHaveLength(POT_MAX_ROWS)
    expect(labels[4].isZero()).toBe(true)
    const tooMany = Array.from({ length: POT_MAX_ROWS + 1 }, () => fourRows[0])
    expect(() => potRowArrays(tooMany)).toThrow("at most 15 rows")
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
