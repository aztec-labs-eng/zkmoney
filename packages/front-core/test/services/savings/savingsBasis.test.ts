import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { savingsCostBasis } from "../../../src/core/services/savings/savingsBasis"
import type { SavingsMoveRecord } from "../../../src/core/services/savings/types"

const ONE = 10n ** 18n
const price = (shares: bigint) => (shares * 107n) / 100n

// Records are created in the order they happened; the replay sorts by start time regardless.
let n = 0
const move = (direction: "in" | "out", extra: Partial<SavingsMoveRecord>): SavingsMoveRecord =>
  ({
    direction,
    withdrawalLocalId: `w${++n}`,
    escrow: "0x00000000000000000000000000000000000000ee",
    nonce: "0x01",
    recipientCommitment: "0x02",
    amount: "0",
    escrowTip: "1",
    startTime: n,
    ...extra,
  } as SavingsMoveRecord)
const landed = (shares: bigint) =>
  move("in", {
    amount: price(shares).toString(),
    deposit: { inboxIndex: "1", amount: shares.toString(), claimed: true },
    landedValue: price(shares).toString(),
  })
const burnt = (shares: bigint, phase: WithdrawalRecord["phase"] = "done") => {
  const out = move("out", { amount: shares.toString() })
  return { out, burn: { localId: out.withdrawalLocalId, phase } as WithdrawalRecord }
}
const burns = (...records: WithdrawalRecord[]) => new Map(records.map((r) => [r.localId, r]))

describe("savingsCostBasis", () => {
  it("adds a move in at its landed value and removes a move out in proportion to its shares", () => {
    // In: 100 shares landed worth $107. Out: 40 of them, taking 40% of the basis with them.
    const first = landed(100n * ONE)
    const { out, burn } = burnt(40n * ONE)
    expect(savingsCostBasis([out, first], burns(burn), 60n * ONE)).toBe((107n * ONE * 60n) / 100n)
    // The Add funds path is a move in like any other: alone, the basis is what it landed.
    expect(savingsCostBasis([landed(100n * ONE)], burns(), 100n * ONE)).toBe(107n * ONE)
  })

  it("keeps a partial move out's remaining basis and counts a second move in on top", () => {
    const first = landed(100n * ONE)
    const { out, burn } = burnt(25n * ONE)
    const second = landed(50n * ONE)
    expect(savingsCostBasis([second, out, first], burns(burn), 125n * ONE)).toBe(
      (107n * ONE * 75n) / 100n + price(50n * ONE),
    )
  })

  it("knows no basis for a move rebuilt without its landed value, or for shares it cannot see", () => {
    const first = landed(100n * ONE)
    const rebuilt = move("in", {
      deposit: { inboxIndex: "1", amount: (10n * ONE).toString(), claimed: true },
    })
    expect(savingsCostBasis([first, rebuilt], burns(), 110n * ONE)).toBeUndefined()
    // Shares that arrived without a move: the replay does not land on what is held.
    expect(savingsCostBasis([landed(100n * ONE)], burns(), 150n * ONE)).toBeUndefined()
    // A move out of more than the records hold is the same gap.
    const held = landed(100n * ONE)
    const { out, burn } = burnt(120n * ONE)
    expect(savingsCostBasis([held, out], burns(burn), 0n)).toBeUndefined()
  })

  it("leaves unclaimed moves in and unmined moves out for later, and reads an empty position as zero", () => {
    const first = landed(100n * ONE)
    const pending = move("in", {
      deposit: { inboxIndex: "1", amount: (10n * ONE).toString(), claimed: false },
    })
    const { out, burn } = burnt(40n * ONE, "submitting")
    expect(savingsCostBasis([first, pending, out], burns(burn), 100n * ONE)).toBe(107n * ONE)
    expect(savingsCostBasis([], burns(), 0n)).toBe(0n)
  })
})
