// @vitest-environment node
/** The pot's signer-side rules: how amounts split, when the pot cannot cover a proposal, and how
 *  signatures read as proposals. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { newPotProposal, potProposalToWire, type PotOutLeg, type PotProposal } from "@obsidion/sdk"
import type { PotSignatureRow } from "@obsidion/front-core"
import {
  centShares,
  defaultPotDebits,
  defaultPotShares,
  describePotProposal,
  groupPotProposals,
  payoutAmounts,
  potShortfall,
  potSlotsWithCredits,
  type PotFunds,
} from "../../../../src/features/paylink/potProposals"

const fmt = (v: bigint) => `$${v}`
const sum = (v: bigint[]) => v.reduce((a, b) => a + b, 0n)
const BOB = AztecAddress.fromStringUnsafe("0x" + "0b".repeat(32))

function row(
  p: PotProposal,
  memberIndex: number,
  over: Partial<PotSignatureRow> = {},
): PotSignatureRow {
  return {
    proposalHash: over.proposalHash ?? `0x${p.salt.toString().slice(2, 10)}`,
    proposal: potProposalToWire(p),
    memberIndex,
    pubkey: "0xpub",
    signature: "0xsig",
    receivedAt: 1_000 + memberIndex,
    ...over,
  }
}

const burn = (amount: bigint, memberIndex = 1): PotOutLeg => ({
  l1Executor: EthAddress.fromString("0x" + "5e".repeat(20)),
  userPayloadHash: Fr.random(),
  amount,
  build: {
    kind: "member",
    factory: "0x" + "fa".repeat(20),
    escrowArgs: {
      route: 1,
      recoveryCommitment: "0x" + "00".repeat(32),
      relayerTip: "1",
      nonce: "0x" + "01".repeat(32),
    },
    releaseTip: "1",
    fpcCut: "0",
    member: { memberIndex, ticket: {} as never },
  },
})

describe("amount splits", () => {
  it.each([
    ["added", [30n, 10n, 0n], 101n, [76n, 25n, 0n]],
    ["equal", [30n, 10n, 0n], 100n, [34n, 33n, 33n]],
    ["added", [0n, 0n], 7n, [4n, 3n]],
  ] as const)("%s split, case %#", (split, added, payable, expected) => {
    const shares = defaultPotShares(split, [...added], payable)
    expect(shares).toEqual(expected)
    expect(sum(shares)).toBe(payable)
  })

  it("debits a payment from the slots in proportion, never past what they hold", () => {
    expect(defaultPotDebits([60n, 40n, 0n], 50n)).toEqual([30n, 20n, 0n])
    expect(defaultPotDebits([60n, 40n], 500n)).toEqual([60n, 40n])
  })
})

describe("potShortfall", () => {
  const funds: PotFunds = { spendable: 100n, pending: 0n, slots: [60n, 40n], credits: [] }

  it("refuses a payment the pot cannot cover", () => {
    const p = newPotProposal("pay", 2, { legs: [{ to: BOB, amount: 150n }] })
    expect(potShortfall(p, funds, fmt)).toBe("The pot holds $100.")
  })

  it("counts a pot that saves' burn as what the payment takes", () => {
    const over = newPotProposal("pay", 2, { out: burn(150n), debits: [60n, 40n] })
    expect(potShortfall(over, funds, fmt)).toBe("The pot holds $100.")
    const ok = newPotProposal("pay", 2, {
      out: burn(50n),
      debits: defaultPotDebits(funds.slots, 50n),
    })
    expect(potShortfall(ok, funds, fmt)).toBeNull()
  })

  it("refuses a burn its debits do not cover: an add this wallet has not scanned yet", () => {
    // The pot holds an add no slot or scanned credit shows, so the burn debits nothing.
    const unseen = { ...funds, spendable: 20n, slots: [0n, 0n] }
    const p = newPotProposal("pay", 2, { out: burn(5n), debits: defaultPotDebits([0n, 0n], 5n) })
    expect(potShortfall(p, unseen, fmt)).toBe(
      "Your wallet hasn't seen every add in this yet. Try again in a minute.",
    )
  })

  it("refuses a payment that leaves members' money uncovered", () => {
    const undebited = newPotProposal("pay", 2, { legs: [{ to: BOB, amount: 50n }] })
    expect(potShortfall(undebited, funds, fmt)).toMatch(/less in the pot/)
    const debited = { ...undebited, debits: defaultPotDebits(funds.slots, 50n) }
    expect(potShortfall(debited, funds, fmt)).toBeNull()
  })

  it("makes a payout add up to what the pot holds", () => {
    const close = (shares: bigint[]) => newPotProposal("close", 2, { shares, slotsTotal: 100n })
    expect(potShortfall(close([50n, 40n]), funds, fmt)).toBe("Amounts must add up to $100.")
    expect(potShortfall(close([60n, 40n]), funds, fmt)).toBeNull()
  })

  it("refuses a close, refund or sweep signed against other slots", () => {
    const stale = newPotProposal("close", 2, { shares: [60n, 40n], slotsTotal: 90n })
    expect(potShortfall(stale, funds, fmt)).toMatch(/Propose it again/)
    const refund = newPotProposal("refund", 2, { slotsTotal: 0n })
    expect(potShortfall(refund, funds, fmt)).toMatch(/Propose it again/)
  })

  describe("with adds no slot holds yet", () => {
    // Bob's 30 is parked to the pot but not credited: in what it holds, in no slot.
    const arrival = { memberIndex: 1, leafIndex: 7n, amount: 30n }
    const withAdd: PotFunds = { ...funds, spendable: 130n, credits: [arrival] }

    it("pays out everything, counting the add into the slot sum the run checks", () => {
      const close = newPotProposal("close", 2, {
        shares: [60n, 70n],
        slotsTotal: 130n,
        credits: [arrival],
      })
      expect(potShortfall(close, withAdd, fmt)).toBeNull()
      expect(potShortfall({ ...close, slotsTotal: 100n }, withAdd, fmt)).toMatch(/again/)
    })

    it("still runs once another run credited the add first", () => {
      const close = newPotProposal("close", 2, {
        shares: [60n, 70n],
        slotsTotal: 130n,
        credits: [arrival],
      })
      const credited: PotFunds = { ...withAdd, slots: [60n, 70n], credits: [] }
      expect(potShortfall(close, credited, fmt)).toBeNull()
    })

    it("refuses an add this wallet has not seen", () => {
      const forged = { memberIndex: 0, leafIndex: 9n, amount: 500n }
      const close = newPotProposal("close", 2, {
        shares: [60n, 70n],
        slotsTotal: 630n,
        credits: [arrival, forged],
      })
      expect(potShortfall(close, withAdd, fmt)).toMatch(/hasn't seen every add/)
    })

    it("lets a payment debit an add before it is counted", () => {
      const pay = newPotProposal("pay", 2, {
        legs: [{ to: BOB, amount: 120n }],
        debits: defaultPotDebits(potSlotsWithCredits(withAdd), 120n),
      })
      // Bob's debit reaches past his slot of 40 into his uncounted 30.
      expect(pay.debits[1]).toBeGreaterThan(40n)
      expect(potShortfall(pay, withAdd, fmt)).toBeNull()
    })

    it("refunds every member's own money, counted or not", () => {
      const refund = newPotProposal("refund", 2, { slotsTotal: 130n, credits: [arrival] })
      expect(potShortfall(refund, withAdd, fmt)).toBeNull()
      expect(potShortfall(refund, { ...withAdd, spendable: 120n }, fmt)).toMatch(/needs \$130/)
    })
  })

  it("refunds only what the pot covers, slots plus extras", () => {
    const refund = (shares: bigint[]) => newPotProposal("refund", 2, { shares, slotsTotal: 100n })
    expect(potShortfall(refund([0n, 0n]), funds, fmt)).toBeNull()
    expect(potShortfall(refund([10n, 0n]), funds, fmt)).toMatch(/needs \$110/)
  })
})

describe("proposals from signatures", () => {
  it("groups signatures by proposal, credits the first signer, drops malformed ones", () => {
    const pay = newPotProposal("pay", 2, { legs: [{ to: BOB, amount: 5n }] })
    const bad = {
      ...row(pay, 0),
      proposalHash: "0xbad",
      proposal: { ...potProposalToWire(pay), legs: [] },
    }
    const groups = groupPotProposals(
      [row(pay, 1, { receivedAt: 5 }), row(pay, 0, { receivedAt: 9 }), bad],
      2,
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.signers).toEqual([0, 1])
    expect(groups[0]!.proposer).toBe(1)
    expect(describePotProposal(groups[0]!.proposal, () => "@bob", fmt)).toBe("Pay @bob $5")
  })

  it("names the member a pot that saves pays by its burn", () => {
    const pay = newPotProposal("pay", 2, { out: burn(7n, 1), debits: [7n, 0n] })
    const members = ["0xalice", BOB.toString()]
    const who = (a: string) => (a === BOB.toString() ? "@bob" : "@alice")
    expect(describePotProposal(pay, who, fmt, members)).toBe("Pay @bob $7")
  })

  it("shows what each member got from the close that ended the pot", () => {
    const close = newPotProposal("close", 2, { shares: [70n, 30n] })
    const groups = groupPotProposals([row(close, 0, { proposalHash: "0xclose" })], 2)
    const status = {
      memberCount: 2,
      contributions: [],
      pendingPayouts: [],
      ended: "closed" as const,
    }
    expect(payoutAmounts(status, groups, new Set(["0xclose"]))).toEqual([70n, 30n])
  })

  it("shows a refund as what each member added, less payments, plus extras", () => {
    const pay = newPotProposal("pay", 2, { legs: [{ to: BOB, amount: 10n }], debits: [10n, 0n] })
    const refund = newPotProposal("refund", 2, { shares: [0n, 5n] })
    const groups = groupPotProposals(
      [row(pay, 0, { proposalHash: "0xpay" }), row(refund, 0, { proposalHash: "0xrefund" })],
      2,
    )
    const status = {
      memberCount: 2,
      contributions: [
        { memberIndex: 0, amount: 40n },
        { memberIndex: 1, amount: 20n },
      ],
      pendingPayouts: [],
      ended: "refunded" as const,
    }
    expect(payoutAmounts(status, groups, new Set(["0xpay", "0xrefund"]))).toEqual([30n, 25n])
  })
})

describe("centShares", () => {
  it("puts every share on whole cents with the total kept", () => {
    const shares = defaultPotShares("equal", [1n, 1n, 1n], 1_000_000_000n)
    expect(shares).toEqual([333_333_334n, 333_333_333n, 333_333_333n])
    expect(centShares(shares, 6)).toEqual([333_340_000n, 333_330_000n, 333_330_000n])
  })

  it("leaves dust under a cent on the largest share", () => {
    expect(centShares([500_005n, 1_000_000n], 6)).toEqual([500_000n, 1_000_005n])
  })
})
