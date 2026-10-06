import { describe, expect, it } from "vitest"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { savingsMoveFigure, savingsMoveStatus } from "../src/features/savings/SavingsMoveRow"
import { savingsEtaCopy } from "../src/features/savings/savingsMoveTiming"

const move = (extra: Partial<SavingsMoveRecord> = {}) =>
  ({ direction: "in", withdrawalLocalId: "w1", startTime: 1, ...extra } as SavingsMoveRecord)
const burn = (phase: WithdrawalRecord["phase"]) => ({ localId: "w1", phase } as WithdrawalRecord)

const ONE = 10n ** 18n
const PRICE = (107n * ONE) / 100n

describe("savingsMoveFigure", () => {
  it("prices a landed deposit's shares at the vault's share price, never as a count", () => {
    const landed = move({
      amount: (25n * ONE).toString(),
      value: (25n * ONE).toString(),
      net: ((2335n * ONE) / 100n).toString(),
      deposit: { inboxIndex: "1", amount: (23n * ONE).toString(), claimed: true },
    })
    expect(savingsMoveFigure(landed, "savings", PRICE)).toBe((2461n * ONE) / 100n)
    // Main gave up the quote's DAI value, whatever the shares are worth.
    expect(savingsMoveFigure(landed, "main", PRICE)).toBe(25n * ONE)
    // Without a price yet, the quote's estimate stands in.
    expect(savingsMoveFigure(landed, "savings")).toBe((2335n * ONE) / 100n)
  })

  it("prices a move out: the shares at the vault's price on Savings, the DAI that lands on Main", () => {
    const out = move({ direction: "out", amount: (10n * ONE).toString() })
    expect(savingsMoveFigure(out, "savings", PRICE)).toBe((107n * ONE) / 10n)
    expect(savingsMoveFigure(out, "savings")).toBeUndefined()
    const quoted = move({
      ...out,
      value: ((1070n * ONE) / 100n).toString(),
      net: (9n * ONE).toString(),
    })
    expect(savingsMoveFigure(quoted, "savings", PRICE)).toBe((107n * ONE) / 10n)
    expect(savingsMoveFigure(quoted, "main", PRICE)).toBe(9n * ONE)
    const landed = move({
      ...quoted,
      deposit: { inboxIndex: "2", amount: ((95n * ONE) / 10n).toString(), claimed: false },
    })
    expect(savingsMoveFigure(landed, "main", PRICE)).toBe((95n * ONE) / 10n)
  })
})

describe("savingsEtaCopy", () => {
  it("counts a leg down, or names a typical duration, in the speed picker's words", () => {
    expect(savingsEtaCopy({ seconds: 12 * 60 + 20, remaining: true })).toBe("About 12 min left")
    expect(savingsEtaCopy({ seconds: 25 * 60, remaining: false })).toBe("Usually about 25 min")
    expect(savingsEtaCopy({ seconds: 90 * 60, remaining: true })).toBe("About 1 h 30 min left")
    expect(savingsEtaCopy({ seconds: 5, remaining: true })).toBe("About 1 min left")
  })
})

describe("savingsMoveStatus", () => {
  it("names the burn's leg until the release, then the wait for the claim, then nothing", () => {
    expect(savingsMoveStatus(move(), burn("submitting"))).toBe("Pending")
    for (const phase of ["l2_mined", "awaiting_proven", "finalizing_l1"] as const) {
      expect(savingsMoveStatus(move(), burn(phase))).toBe("Moving to Savings")
      expect(savingsMoveStatus(move({ direction: "out" }), burn(phase))).toBe("Moving to Main")
    }
    expect(savingsMoveStatus(move(), burn("done"))).toBe("Crediting")
    expect(
      savingsMoveStatus(
        move({ deposit: { inboxIndex: "1", amount: "2", claimed: false } }),
        burn("done"),
      ),
    ).toBe("Crediting")
    expect(
      savingsMoveStatus(
        move({ deposit: { inboxIndex: "1", amount: "2", claimed: true } }),
        burn("done"),
      ),
    ).toBeUndefined()
  })

  it("keeps the last check's message on the record's shape", () => {
    const checked = move({ lastCheck: { at: 1, message: "claim refused: no message" } })
    expect(checked.lastCheck?.message).toContain("claim refused")
  })

  it("reads a failed burn as failed, and a move with no burn record as crediting", () => {
    expect(savingsMoveStatus(move(), burn("failed"))).toBe("Failed")
    expect(savingsMoveStatus(move())).toBe("Crediting")
  })
})
