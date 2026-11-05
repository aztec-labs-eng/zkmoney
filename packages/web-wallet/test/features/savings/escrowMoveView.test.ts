import { describe, expect, it } from "vitest"
import { isSavingsMoveSettled, savingsMoveLabel } from "@obsidion/front-core"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import {
  escrowMoveFigure,
  escrowMoveStatus,
  recoveredTo,
} from "../../../src/features/savings/escrow/escrowMoveView"
import { shortL1Addr } from "../../../src/ui/format"

const move = (extra: Partial<SavingsMoveRecord> = {}) =>
  ({ direction: "in", withdrawalLocalId: "w1", startTime: 1, ...extra }) as SavingsMoveRecord
const burn = (phase: WithdrawalRecord["phase"]) => ({ localId: "w1", phase }) as WithdrawalRecord

const ONE = 10n ** 18n
const PRICE = (107n * ONE) / 100n

describe("escrowMoveFigure", () => {
  it("credits Savings with what a move in put in, from its quote, whatever the shares are worth", () => {
    const landed = move({
      amount: (25n * ONE).toString(),
      value: (25n * ONE).toString(),
      net: ((2335n * ONE) / 100n).toString(),
      deposit: { inboxIndex: "1", amount: (23n * ONE).toString(), claimed: true },
    })
    expect(escrowMoveFigure(landed, "savings", PRICE)).toBe((2335n * ONE) / 100n)
    expect(escrowMoveFigure(landed, "main", PRICE)).toBe(25n * ONE)
    // A move rebuilt from its burn has no quote: the landed shares at the price.
    const rebuilt = move({ ...landed, value: undefined, net: undefined })
    expect(escrowMoveFigure(rebuilt, "savings", PRICE)).toBe((2461n * ONE) / 100n)
    expect(escrowMoveFigure(rebuilt, "savings")).toBeUndefined()
  })

  it("prices a move out: the shares at the vault's price on Savings, the DAI that lands on Main", () => {
    const out = move({ direction: "out", amount: (10n * ONE).toString() })
    expect(escrowMoveFigure(out, "savings", PRICE)).toBe((107n * ONE) / 10n)
    expect(escrowMoveFigure(out, "savings")).toBeUndefined()
    const quoted = move({
      ...out,
      value: ((1070n * ONE) / 100n).toString(),
      net: (9n * ONE).toString(),
    })
    expect(escrowMoveFigure(quoted, "savings", PRICE)).toBe((107n * ONE) / 10n)
    expect(escrowMoveFigure(quoted, "main", PRICE)).toBe(9n * ONE)
    const landed = move({
      ...quoted,
      deposit: { inboxIndex: "2", amount: ((95n * ONE) / 10n).toString(), claimed: false },
    })
    expect(escrowMoveFigure(landed, "main", PRICE)).toBe((95n * ONE) / 10n)
  })

  it("debits Savings for a move out with what the vault paid, once read, whatever the price is now", () => {
    const read = move({
      direction: "out",
      amount: (10n * ONE).toString(),
      value: ((1070n * ONE) / 100n).toString(),
      vault: {
        txHash: "0x01",
        assets: ((1060n * ONE) / 100n).toString(),
        shares: (10n * ONE).toString(),
      },
    })
    expect(escrowMoveFigure(read, "savings", PRICE)).toBe((1060n * ONE) / 100n)
    expect(escrowMoveFigure({ ...read, value: undefined }, "savings", PRICE * 2n)).toBe(
      (1060n * ONE) / 100n,
    )
  })
})

describe("escrowMoveStatus", () => {
  it("ends a move an old version's record left unfinished, as one that needs recovery", () => {
    const retired = move({ retired: true })
    expect(escrowMoveStatus(retired, burn("done"))).toBe("Needs recovery") // slice-check-ignore: a StatusLabel value, not copy
    expect(isSavingsMoveSettled(retired, burn("done"))).toBe(true)
    expect(escrowMoveStatus(move(), burn("done"))).toBe(savingsMoveLabel("in"))
    const claimed = move({
      retired: true,
      deposit: { inboxIndex: "1", amount: "1", claimed: true },
    })
    expect(escrowMoveStatus(claimed, burn("done"))).toBeUndefined()
  })

  it("ends a move whose escrow's DAI was recovered, and says where it went", () => {
    const to = "0x1234000000000000000000000000000000abcd"
    const recovered = move({ recovered: { to, txHashes: ["0x01"] } })
    expect(escrowMoveStatus(recovered, burn("done"))).toBe("Recovered")
    expect(isSavingsMoveSettled(recovered, burn("done"))).toBe(true)
    expect(recoveredTo(recovered)).toContain(shortL1Addr(to))
    expect(isSavingsMoveSettled(move(), burn("done"))).toBe(false)
  })

  it("keeps one state from submit until the deposit is claimed, then nothing", () => {
    for (const phase of ["submitting", "l2_mined", "finalizing_l1", "done"] as const) {
      expect(escrowMoveStatus(move(), burn(phase))).toBe(savingsMoveLabel("in"))
      expect(escrowMoveStatus(move({ direction: "out" }), burn(phase))).toBe(
        savingsMoveLabel("out"),
      )
    }
    const deposit = { inboxIndex: "1", amount: "2", claimed: false }
    expect(escrowMoveStatus(move({ deposit }), burn("done"))).toBe(savingsMoveLabel("in"))
    expect(
      escrowMoveStatus(move({ deposit: { ...deposit, claimed: true } }), burn("done")),
    ).toBeUndefined()
  })

  it("reads a failed burn as failed, and a move with no burn record as still moving", () => {
    expect(escrowMoveStatus(move(), burn("failed"))).toBe("Failed")
    expect(escrowMoveStatus(move())).toBe(savingsMoveLabel("in"))
  })
})
