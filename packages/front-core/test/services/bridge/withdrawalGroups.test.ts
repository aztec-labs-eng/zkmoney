import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  isWithdrawalGroupTerminal,
  withdrawalGroupAmount,
  withdrawalGroupTime,
  withdrawalGroupsOf,
  worstWithdrawalPhase,
  type WithdrawalGroup,
} from "../../../src/core/services/bridge/withdrawalGroups"

const GROUP_A = `0x${"a1".repeat(16)}` as Hex
const GROUP_B = `0x${"b2".repeat(16)}` as Hex
const RECIPIENT = "0x0000000000000000000000000000000000000003"

let seq = 0

function record(overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
  seq += 1
  return {
    localId: `wdraw_${seq}`,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    phase: "done",
    startTime: 1_000 + seq,
    ...overrides,
  } as WithdrawalRecord
}

const gas = (overrides: Partial<WithdrawalRecord> = {}) =>
  record({ groupId: GROUP_A, groupLeg: "gas", ...overrides })
const funds = (overrides: Partial<WithdrawalRecord> = {}) =>
  record({ groupId: GROUP_A, groupLeg: "funds", ...overrides })

function groupOf(...records: WithdrawalRecord[]): WithdrawalGroup {
  const [group] = withdrawalGroupsOf(records)
  return group
}

describe("withdrawalGroupsOf", () => {
  it("groups records by groupId, gas first, and leaves ungrouped records out", () => {
    const f = funds({ startTime: 10 })
    const g = gas({ startTime: 20 })
    const groups = withdrawalGroupsOf([record(), f, g])
    expect(groups).toHaveLength(1)
    expect(groups[0].groupId).toBe(GROUP_A)
    expect(groups[0].records).toEqual([g, f])
    expect(groups[0].legs).toEqual({ gas: g, funds: f })
  })

  it("orders groups by their earliest startTime", () => {
    const groups = withdrawalGroupsOf([
      gas({ groupId: GROUP_B, startTime: 50 }),
      funds({ startTime: 40 }),
      gas({ startTime: 30 }),
      funds({ groupId: GROUP_B, startTime: 60 }),
    ])
    expect(groups.map((g) => g.groupId)).toEqual([GROUP_A, GROUP_B])
  })

  it("matches a groupId whatever its hex case", () => {
    const groups = withdrawalGroupsOf([gas(), funds({ groupId: GROUP_A.toUpperCase() as Hex })])
    expect(groups).toHaveLength(1)
    expect(groups[0].records).toHaveLength(2)
  })

  it("keeps the latest record per leg when a leg was sent again", () => {
    const first = funds({ phase: "failed", startTime: 20, endTime: 21 })
    const again = funds({ phase: "submitting", startTime: 30 })
    const group = groupOf(gas({ startTime: 10 }), again, first)
    expect(group.legs.funds).toBe(again)
    expect(group.records).toEqual([group.legs.gas, first, again])
  })
})

describe("isWithdrawalGroupTerminal", () => {
  it("is true only once every present leg has settled", () => {
    expect(
      isWithdrawalGroupTerminal(groupOf(gas({ phase: "done" }), funds({ phase: "l2_mined" }))),
    ).toBe(false)
    expect(
      isWithdrawalGroupTerminal(groupOf(gas({ phase: "done" }), funds({ phase: "failed" }))),
    ).toBe(true)
    expect(isWithdrawalGroupTerminal(groupOf(gas({ phase: "recoverable" })))).toBe(false)
  })

  it("keeps a group open while its funds leg is unsent, unless the gas leg failed", () => {
    expect(isWithdrawalGroupTerminal(groupOf(gas({ phase: "done" })))).toBe(false)
    expect(isWithdrawalGroupTerminal(groupOf(gas({ phase: "recovered" })))).toBe(false)
    expect(isWithdrawalGroupTerminal(groupOf(gas({ phase: "failed" })))).toBe(true)
  })
})

describe("worstWithdrawalPhase", () => {
  it("shows failed over everything", () => {
    expect(worstWithdrawalPhase(groupOf(gas({ phase: "done" }), funds({ phase: "failed" })))).toBe(
      "failed",
    )
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "failed" }), funds({ phase: "l2_mined" }))),
    ).toBe("failed")
  })

  it("shows recoverable over an in-flight leg", () => {
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "recoverable" }), funds({ phase: "submitting" }))),
    ).toBe("recoverable")
  })

  it("shows the earliest in-flight phase in machine order", () => {
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "done" }), funds({ phase: "submitting" }))),
    ).toBe("submitting")
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "finalizing_l1" }), funds({ phase: "l2_mined" }))),
    ).toBe("l2_mined")
    expect(
      worstWithdrawalPhase(
        groupOf(gas({ phase: "swapping" }), funds({ phase: "awaiting_proven" })),
      ),
    ).toBe("awaiting_proven")
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "swapping" }), funds({ phase: "done" }))),
    ).toBe("swapping")
  })

  it("shows recovered over done, and done when every leg is paid", () => {
    expect(
      worstWithdrawalPhase(groupOf(gas({ phase: "recovered" }), funds({ phase: "done" }))),
    ).toBe("recovered")
    expect(worstWithdrawalPhase(groupOf(gas({ phase: "done" }), funds({ phase: "done" })))).toBe(
      "done",
    )
  })

  it("reads a single-leg group off that leg", () => {
    expect(worstWithdrawalPhase(groupOf(gas({ phase: "failed" })))).toBe("failed")
  })
})

describe("withdrawalGroupTime", () => {
  it("is the latest endTime once every leg has settled", () => {
    const group = groupOf(
      gas({ phase: "done", startTime: 10, endTime: 500 }),
      funds({ phase: "done", startTime: 20, endTime: 300 }),
    )
    expect(withdrawalGroupTime(group)).toBe(500)
  })

  it("is the latest startTime while a leg is still in flight", () => {
    const group = groupOf(
      gas({ phase: "done", startTime: 10, endTime: 500 }),
      funds({ phase: "l2_mined", startTime: 20 }),
    )
    expect(withdrawalGroupTime(group)).toBe(20)
  })
})

describe("withdrawalGroupAmount", () => {
  it("adds decimal amounts exactly", () => {
    expect(withdrawalGroupAmount(groupOf(gas({ amount: "0.1" }), funds({ amount: "0.2" })))).toBe(
      "0.3",
    )
  })

  it("adds amounts of mixed scale", () => {
    expect(withdrawalGroupAmount(groupOf(gas({ amount: "1.25" }), funds({ amount: "0.5" })))).toBe(
      "1.75",
    )
    expect(withdrawalGroupAmount(groupOf(gas({ amount: "2" }), funds({ amount: "0.005" })))).toBe(
      "2.005",
    )
    expect(withdrawalGroupAmount(groupOf(gas({ amount: "1.5" }), funds({ amount: "0.5" })))).toBe(
      "2",
    )
  })

  it("names a single-leg group's own amount", () => {
    expect(withdrawalGroupAmount(groupOf(gas({ amount: "12.5" })))).toBe("12.5")
  })

  it("sums the latest try of a leg sent again, not every attempt", () => {
    const group = groupOf(
      gas({ amount: "1", startTime: 10 }),
      funds({ amount: "5", phase: "failed", startTime: 20 }),
      funds({ amount: "5", phase: "done", startTime: 30 }),
    )
    expect(withdrawalGroupAmount(group)).toBe("6")
  })
})
