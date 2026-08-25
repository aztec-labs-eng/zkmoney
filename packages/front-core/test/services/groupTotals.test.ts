import { describe, expect, it } from "vitest"
import type { GroupStatus } from "@obsidion/core/types"
import { MAX_GROUP_PAYOUT_LEGS, padGroupPayoutLegs, parseGroupSalt } from "@obsidion/sdk"
import { groupTotals, proRataClose, proRataCloseProposal, randomSalt } from "../../src/index.js"

const SALT = "0x0a" + "5a".repeat(31)

function status(overrides: Partial<GroupStatus> = {}): GroupStatus {
  return {
    memberCount: 3,
    mode: "multisig",
    threshold: 2,
    tokenAddress: "0x" + "aa".repeat(32),
    closed: false,
    balance: 0n,
    contributions: [],
    payouts: [],
    ...overrides,
  }
}

const sum = (amounts: bigint[]) => amounts.reduce((t, a) => t + a, 0n)

describe("groupTotals", () => {
  it("reports a zero row per roster slot for a group nobody has funded", () => {
    const { perMember, balance } = groupTotals(status({ memberCount: 2 }))
    expect(balance).toBe(0n)
    expect(perMember).toEqual([
      { memberIndex: 0, in: 0n, out: 0n, net: 0n },
      { memberIndex: 1, in: 0n, out: 0n, net: 0n },
    ])
  })

  it("sums repeat contributions per slot and leaves the untouched slots at zero", () => {
    const { perMember, balance } = groupTotals(
      status({
        balance: 700n,
        contributions: [
          { memberIndex: 1, amount: 400n },
          { memberIndex: 1, amount: 300n },
        ],
      }),
    )
    expect(balance).toBe(700n)
    expect(perMember[1]).toEqual({ memberIndex: 1, in: 700n, out: 0n, net: 700n })
    expect(perMember[0].net).toBe(0n)
    expect(perMember[2].net).toBe(0n)
  })

  it("nets payouts against contributions, going negative when a member took out more", () => {
    const { perMember } = groupTotals(
      status({
        balance: 150n,
        contributions: [
          { memberIndex: 0, amount: 100n },
          { memberIndex: 1, amount: 100n },
        ],
        payouts: [
          { memberIndex: 1, amount: 50n, proposalHash: "0x01" },
          { memberIndex: 2, amount: 100n, proposalHash: "0x01" },
        ],
      }),
    )
    expect(perMember[0]).toEqual({ memberIndex: 0, in: 100n, out: 0n, net: 100n })
    expect(perMember[1]).toEqual({ memberIndex: 1, in: 100n, out: 50n, net: 50n })
    expect(perMember[2]).toEqual({ memberIndex: 2, in: 0n, out: 100n, net: -100n })
  })

  it("takes the balance from chain rather than re-deriving it from the ledgers", () => {
    const { balance } = groupTotals(
      status({ balance: 42n, contributions: [{ memberIndex: 0, amount: 999n }] }),
    )
    expect(balance).toBe(42n)
  })

  it("ignores ledger entries outside the roster", () => {
    const { perMember } = groupTotals(
      status({ memberCount: 2, contributions: [{ memberIndex: 7, amount: 100n }] }),
    )
    expect(perMember).toHaveLength(2)
    expect(sum(perMember.map((m) => m.in))).toBe(0n)
  })
})

describe("proRataClose", () => {
  it("pays the whole balance to a lone contributor", () => {
    const payout = proRataClose(
      status({ balance: 500n, contributions: [{ memberIndex: 2, amount: 500n }] }),
      SALT,
    )
    expect(payout).toEqual({ recipients: [2], amounts: [500n], salt: SALT, close: true })
  })

  it("marks the proposal as closing the group", () => {
    const payout = proRataClose(status(), SALT)
    expect(payout.close).toBe(true)
  })

  it("splits in proportion to net and hands the rounding remainder to the largest", () => {
    const payout = proRataClose(
      status({
        balance: 100n,
        contributions: [
          { memberIndex: 0, amount: 50n },
          { memberIndex: 1, amount: 33n },
          { memberIndex: 2, amount: 17n },
        ],
      }),
      SALT,
    )
    // Floors are 50 / 33 / 17 — exact here, so nothing moves.
    expect(payout.recipients).toEqual([0, 1, 2])
    expect(payout.amounts).toEqual([50n, 33n, 17n])
    expect(sum(payout.amounts)).toBe(100n)
  })

  it("keeps the sum exact when the division does not come out even", () => {
    const payout = proRataClose(
      status({
        balance: 10n,
        contributions: [
          { memberIndex: 0, amount: 1n },
          { memberIndex: 1, amount: 1n },
          { memberIndex: 2, amount: 1n },
        ],
      }),
      SALT,
    )
    // 10/3 floors to 3 each; the leftover 1 goes to the largest net, which ties at slot 0.
    expect(payout.recipients).toEqual([0, 1, 2])
    expect(payout.amounts).toEqual([4n, 3n, 3n])
    expect(sum(payout.amounts)).toBe(10n)
  })

  it("gives the remainder to the largest net contributor, not the first", () => {
    const payout = proRataClose(
      status({
        balance: 100n,
        contributions: [
          { memberIndex: 0, amount: 1n },
          { memberIndex: 1, amount: 1n },
          { memberIndex: 2, amount: 4n },
        ],
      }),
      SALT,
    )
    // Floors are 16 / 16 / 66; the leftover 2 lands on slot 2.
    expect(payout.recipients).toEqual([0, 1, 2])
    expect(payout.amounts).toEqual([16n, 16n, 68n])
    expect(sum(payout.amounts)).toBe(100n)
  })

  it("splits on net, not gross, once payouts have been made", () => {
    const payout = proRataClose(
      status({
        balance: 100n,
        contributions: [
          { memberIndex: 0, amount: 900n },
          { memberIndex: 1, amount: 100n },
        ],
        payouts: [{ memberIndex: 0, amount: 900n, proposalHash: "0x01" }],
      }),
      SALT,
    )
    // Slot 0 is net zero despite the largest gross contribution.
    expect(payout).toEqual({ recipients: [1], amounts: [100n], salt: SALT, close: true })
  })

  it("excludes net-negative members and still sums to the balance", () => {
    const payout = proRataClose(
      status({
        balance: 100n,
        contributions: [
          { memberIndex: 0, amount: 200n },
          { memberIndex: 1, amount: 50n },
        ],
        payouts: [{ memberIndex: 2, amount: 150n, proposalHash: "0x01" }],
      }),
      SALT,
    )
    expect(payout.recipients).toEqual([0, 1])
    expect(sum(payout.amounts)).toBe(100n)
  })

  it("drops legs that floor to zero", () => {
    const payout = proRataClose(
      status({
        balance: 2n,
        contributions: [
          { memberIndex: 0, amount: 100n },
          { memberIndex: 1, amount: 1n },
        ],
        payouts: [{ memberIndex: 2, amount: 99n, proposalHash: "0x01" }],
      }),
      SALT,
    )
    expect(payout.recipients).toEqual([0])
    expect(payout.amounts).toEqual([2n])
  })

  it("proposes nothing for a closed group", () => {
    const payout = proRataClose(
      status({
        closed: true,
        balance: 0n,
        contributions: [{ memberIndex: 0, amount: 500n }],
        payouts: [{ memberIndex: 1, amount: 500n, proposalHash: "0x01" }],
      }),
      SALT,
    )
    expect(payout).toEqual({ recipients: [], amounts: [], salt: SALT, close: true })
  })

  it("proposes nothing for an empty group", () => {
    expect(proRataClose(status(), SALT)).toEqual({
      recipients: [],
      amounts: [],
      salt: SALT,
      close: true,
    })
  })

  it("refuses a balance no member is net-positive for", () => {
    expect(() =>
      proRataClose(
        status({ balance: 100n, payouts: [{ memberIndex: 0, amount: 1n, proposalHash: "0x01" }] }),
        SALT,
      ),
    ).toThrow(/net-positive/)
  })

  it("mints a fresh salt when the caller does not pin one", () => {
    const a = proRataClose(status({ balance: 1n, contributions: [{ memberIndex: 0, amount: 1n }] }))
    const b = proRataClose(status({ balance: 1n, contributions: [{ memberIndex: 0, amount: 1n }] }))
    expect(a.salt).toMatch(/^0x[0-1][0-9a-f]{63}$/)
    expect(a.salt).not.toBe(b.salt)
    // Every mint has to survive the sdk's own salt parser.
    expect(() => parseGroupSalt(randomSalt())).not.toThrow()
    expect(() => parseGroupSalt(a.salt)).not.toThrow()
  })
})

describe("proRataClose leg cap", () => {
  /** `count` members who each put in `i + 1` units and took nothing out. */
  const evenGroup = (count: number, unit = 1n) =>
    status({
      memberCount: count,
      balance: Array.from({ length: count }, (_, i) => BigInt(i + 1) * unit).reduce(
        (t, a) => t + a,
        0n,
      ),
      contributions: Array.from({ length: count }, (_, i) => ({
        memberIndex: i,
        amount: BigInt(i + 1) * unit,
      })),
    })

  it("closes in one proposal when every member owed fits under the cap", () => {
    const group = evenGroup(MAX_GROUP_PAYOUT_LEGS)
    const { payout, residual } = proRataCloseProposal(group, SALT)
    expect(payout.recipients).toEqual([0, 1, 2, 3, 4, 5])
    expect(payout.close).toBe(true)
    expect(residual).toBe(0n)
    expect(sum(payout.amounts)).toBe(group.balance)
  })

  it("caps a ten-member group at the six largest and reports the residual", () => {
    const group = evenGroup(10)
    const { payout, residual } = proRataCloseProposal(group, SALT)
    expect(payout.recipients).toHaveLength(MAX_GROUP_PAYOUT_LEGS)
    // The six largest nets are slots 4..9; recipients come back strictly increasing.
    expect(payout.recipients).toEqual([4, 5, 6, 7, 8, 9])
    expect(payout.close).toBe(false)
    expect(residual).toBeGreaterThan(0n)
    // The proposal pays exactly what its legs add up to, and nothing is invented or lost.
    expect(sum(payout.amounts) + residual).toBe(group.balance)
  })

  it("never emits legs the contract would reject", () => {
    const { payout } = proRataCloseProposal(evenGroup(10), SALT)
    expect(() => padGroupPayoutLegs(payout)).not.toThrow()
  })

  it("closes on the follow-up round once the capped payout has landed", () => {
    const group = evenGroup(10)
    const first = proRataCloseProposal(group, SALT)
    const next = status({
      memberCount: 10,
      balance: first.residual,
      contributions: group.contributions,
      payouts: first.payout.recipients.map((memberIndex, i) => ({
        memberIndex,
        amount: first.payout.amounts[i],
        proposalHash: "0x01",
      })),
    })
    const second = proRataCloseProposal(next, SALT)
    expect(second.payout.close).toBe(true)
    expect(second.residual).toBe(0n)
    expect(second.payout.recipients).toEqual([0, 1, 2, 3])
    expect(sum(second.payout.amounts)).toBe(first.residual)
  })

  it("keeps the capped split proportional to net", () => {
    const group = status({
      memberCount: 8,
      balance: 800n,
      contributions: Array.from({ length: 8 }, (_, i) => ({
        memberIndex: i,
        amount: BigInt(i + 1) * 100n,
      })),
    })
    // Nets are 100..800 summing to 3600; shares of 800 floor to 22/44/66/88/111/133/155/177 and
    // the 4-unit remainder lands on slot 7. Slots 0 and 1 fall outside the six largest.
    const { payout, residual } = proRataCloseProposal(group, SALT)
    expect(payout.recipients).toEqual([2, 3, 4, 5, 6, 7])
    expect(payout.amounts).toEqual([66n, 88n, 111n, 133n, 155n, 181n])
    expect(sum(payout.amounts) + residual).toBe(800n)
  })

  it("exposes the capped proposal through proRataClose too", () => {
    expect(proRataClose(evenGroup(10), SALT).close).toBe(false)
  })
})
