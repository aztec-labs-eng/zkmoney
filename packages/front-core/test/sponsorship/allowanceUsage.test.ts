import { describe, expect, it } from "vitest"
import type { ClaimFpcAllowanceNote } from "@obsidion/sdk"
import { allowanceUsage, currentAllowanceNotes } from "../../src/core/sponsorship/allowanceUsage"

const AZTEC = 10n ** 18n
const DAILY = 500n * AZTEC

const note = (txHash: string, available: bigint, refilledAt = 100n): ClaimFpcAllowanceNote => ({
  txHash,
  blockNumber: 0,
  available,
  refilledAt,
})

describe("allowanceUsage", () => {
  it("gives each tx what its note dropped, split by whether it broadcast a deposit address", () => {
    // A PXE returns notes in no order: send cost 30, pool 5, withdraw 100 and receive 15.
    const notes = [
      note("withdraw", 365n * AZTEC),
      note("send", 470n * AZTEC),
      note("receive", 350n * AZTEC),
      note("pool", 465n * AZTEC),
    ]
    expect(allowanceUsage(notes, DAILY, new Set(["pool", "receive"]))).toEqual({
      yours: 130n * AZTEC,
      depositAddresses: 20n * AZTEC,
    })
  })

  it("counts only the allowance held now", () => {
    const notes = [
      note("old", 100n * AZTEC, 100n),
      note("old2", 40n * AZTEC, 100n),
      note("refill", 450n * AZTEC, 200n),
    ]
    expect(currentAllowanceNotes(notes).map((n) => n.txHash)).toEqual(["refill"])
    expect(allowanceUsage(notes, DAILY, new Set(["old"]))).toEqual({
      yours: 50n * AZTEC,
      depositAddresses: 0n,
    })
  })

  it("is empty before the first sponsored batch", () => {
    expect(allowanceUsage([], DAILY, new Set())).toEqual({ yours: 0n, depositAddresses: 0n })
  })
})
