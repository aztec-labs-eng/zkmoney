import type { HoldingPrice, MoveRecord, MoveState } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { savingsMoveRow } from "../../../src/flows/savings/savingsMoveRow"
import shared from "../../../src/savings/savingsMove.copy"
import copy from "../../../src/savings/SavingsMoveRow/SavingsMoveRow.copy"
import { savingsEtaCopy } from "../../../src/savings/savingsEta"

const ONE = 10n ** 18n
/** A vault of an 18-decimal asset whose share redeems for 1.07. */
const PRICE = {
  sharePrice: (107n * ONE) / 100n,
  shareDecimals: 18,
  assetDecimals: 18,
  assetSymbol: "USDS",
} as HoldingPrice
const PENDING: MoveState = { kind: "pending" }
const DONE: MoveState = { kind: "done" }
const DELAYED: MoveState = { kind: "delayed", reason: "relayerDropped", dropped: true }

/** 10 shares moving in, their burn mined; `over` sets any field. */
const move = (over: Partial<MoveRecord> = {}) =>
  ({ direction: "in", amount: 10n * ONE, phase: "burned", ...over } as MoveRecord)
const SWAP = { direction: "out", intoHoldingId: "fea-b" } as const

describe("savingsMoveRow", () => {
  it.each([
    ["credits Savings with a move in", {}, "savings", "+"],
    ["debits Main for a move in", {}, "main", "-"],
    ["credits Main with a move out", { direction: "out" }, "main", "+"],
    ["debits Savings for a move out", { direction: "out" }, "savings", "-"],
    ["signs no swap, which stays in Savings", SWAP, "savings", ""],
  ] as const)("%s", (_, over, perspective, sign) => {
    const row = savingsMoveRow({ move: move(over), state: PENDING, perspective, price: PRICE })
    expect(row.sign).toBe(sign)
    expect(row.figure).toBeDefined()
    expect(row.amount.startsWith(sign)).toBe(true)
  })

  it("shows a dash for a figure not yet priced", () => {
    const row = savingsMoveRow({ move: move(SWAP), state: PENDING, perspective: "savings" })
    expect(row.figure).toBeUndefined()
    expect(row.amount).toBe(copy.noFigure)
  })

  it.each([
    ["a move in on its way", {}, PENDING, shared.movingIn],
    ["a move out on its way", { direction: "out" }, PENDING, shared.movingOut],
    ["a swap on its way", SWAP, PENDING, shared.switching],
    ["a delayed move", {}, DELAYED, shared.delayed],
    ["a failed move", { phase: "failed" }, { kind: "failed" }, shared.failed],
    ["a recovered move", { phase: "recovered" }, { kind: "recovered" }, shared.recovered],
    ["a move an old version left unfinished", { phase: "migrated" }, DONE, copy.stranded],
    ["a move whose funds landed", { phase: "claimed" }, DONE, undefined],
  ] as const)("labels %s", (_, over, state, status) => {
    expect(savingsMoveRow({ move: move(over), state, perspective: "savings" }).status).toBe(status)
  })

  it("says what a move waits on, else the time it has left while it moves", () => {
    const eta = { seconds: 600, remaining: true }
    const detail = (state: MoveState) =>
      savingsMoveRow({ move: move(), state, perspective: "savings", eta }).detail
    expect(detail(DELAYED)).toBe(copy.delay.relayerDropped)
    expect(detail(PENDING)).toBe(savingsEtaCopy(eta))
    expect(detail(DONE)).not.toBe(savingsEtaCopy(eta))
  })
})
