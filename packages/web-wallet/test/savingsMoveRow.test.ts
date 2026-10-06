import { describe, expect, it } from "vitest"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { savingsMoveStatus } from "../src/features/savings/SavingsMoveRow"

const move = (extra: Partial<SavingsMoveRecord> = {}) =>
  ({ direction: "in", withdrawalLocalId: "w1", startTime: 1, ...extra } as SavingsMoveRecord)
const burn = (phase: WithdrawalRecord["phase"]) => ({ localId: "w1", phase } as WithdrawalRecord)

describe("savingsMoveStatus", () => {
  it("names the burn's leg until the release, then the wait for the claim, then nothing", () => {
    expect(savingsMoveStatus(move(), burn("submitting"))).toBe("Pending")
    expect(savingsMoveStatus(move(), burn("awaiting_proven"))).toBe("Releasing")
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

  it("reads a failed burn as failed, and a move with no burn record as crediting", () => {
    expect(savingsMoveStatus(move(), burn("failed"))).toBe("Failed")
    expect(savingsMoveStatus(move())).toBe("Crediting")
  })
})
