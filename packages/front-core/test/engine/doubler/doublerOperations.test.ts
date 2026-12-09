/**
 * A doubler operation is its row's only record: opening a game, a bet and a won bet's claim each
 * file a row, a bet's row learns how it landed when its round is revealed, and the feed shows them.
 */
import { describe, expect, it } from "vitest"
import { operationRows } from "../../../src/engine/operations/operations"
import {
  operationTransition,
  type DoublerPayload,
  type OperationEvent,
  type OperationRecord,
} from "../../../src/engine/operations/operationTransition"
import { feedOf, token } from "../feedFixtures"

const payload: DoublerPayload = {
  networkId: "net",
  token,
  amountAtomic: "40000000000000000000",
  game: "fragment",
}
const bet = { ...payload, flip: "3", heads: true }

const op = (operationId: string, kind: string, p: DoublerPayload, startedAt = 1_000) =>
  ({
    operationId,
    flow: kind,
    summary: "",
    state: "settled",
    txHash: `0x${operationId}`,
    startedAt,
    endedAt: startedAt + 1,
    kind,
    payload: p,
  } as OperationRecord)

describe("operationTransition: a doubler bet's landing", () => {
  const cases: [string, OperationRecord, OperationEvent, DoublerPayload | undefined][] = [
    [
      "a win marks the bet won",
      op("b", "doubler-bet", bet),
      { type: "flipLanded", won: true },
      { ...bet, outcome: "won" },
    ],
    [
      "a loss marks the bet lost",
      op("b", "doubler-bet", bet),
      { type: "flipLanded", won: false },
      { ...bet, outcome: "lost" },
    ],
    [
      "a landed bet keeps its result",
      op("b", "doubler-bet", { ...bet, outcome: "won" }),
      { type: "flipLanded", won: false },
      undefined,
    ],
    [
      "an open has no landing",
      op("o", "doubler-open", payload),
      { type: "flipLanded", won: true },
      undefined,
    ],
    [
      "a claim has no landing",
      op("c", "doubler-claim", payload),
      { type: "flipLanded", won: true },
      undefined,
    ],
    [
      "a doubler row takes no memo",
      op("b", "doubler-bet", bet),
      { type: "noted", memo: "lunch" },
      undefined,
    ],
  ]
  it.each(cases)("%s", (_name, before, event, after) => {
    const next = operationTransition(before, event)
    if (after === undefined) expect(next).toBeUndefined()
    else expect(next).toEqual({ ...before, payload: after })
  })
})

describe("doubler rows", () => {
  const records = [
    op("o", "doubler-open", payload, 1_000),
    op("b", "doubler-bet", { ...bet, outcome: "lost" }, 2_000),
    op("c", "doubler-claim", payload, 3_000),
    op("w", "doubler-withdraw-pot", payload, 4_000),
  ]

  it("derives each operation's row, with its game and a bet's side and result", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    expect(rows.map((r) => [r.id, r.action, r.status])).toEqual([
      ["0xo", "doubler_open", "success"],
      ["0xb", "doubler_bet", "success"],
      ["0xc", "doubler_claim", "success"],
      ["0xw", "doubler_withdraw_pot", "success"],
    ])
    expect(rows[1]).toMatchObject({ game: "fragment", heads: true, outcome: "lost" })
  })

  it("shows every row in the feed: an open and a bet spend, a claim and a pot's withdrawal pay", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    const items = feedOf({ rows, operations: records }).items
    expect(
      items.map((i) => (i.kind === "tx" ? [i.tx.action, i.direction, i.contact] : [i.kind])),
    ).toEqual([
      ["doubler_withdraw_pot", "in", undefined],
      ["doubler_claim", "in", undefined],
      ["doubler_bet", "out", undefined],
      ["doubler_open", "out", undefined],
    ])
  })
})
