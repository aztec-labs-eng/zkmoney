/**
 * A Long shot operation is its row's only record: opening a game, a bet and a won bet's claim each file a row, a bet's
 * row learns how it landed when its round is revealed, and the feed shows them.
 */
import { describe, expect, it } from "vitest"
import { operationRows } from "../../../src/engine/operations/operations"
import {
  operationTransition,
  type LongShotPayload,
  type OperationEvent,
  type OperationRecord,
} from "../../../src/engine/operations/operationTransition"
import { feedOf, token } from "../feedFixtures"

const payload: LongShotPayload = {
  networkId: "net",
  token,
  amountAtomic: "10000000000000000",
  game: "fragment",
}
const bet = { ...payload, bet: "3", pot: "10000000000000000000" }

const op = (operationId: string, kind: string, p: object, startedAt = 1_000) =>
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

describe("operationTransition: a Long shot bet's landing", () => {
  const cases: [string, OperationRecord, OperationEvent, object | undefined][] = [
    [
      "a win marks the bet won",
      op("b", "longshot-bet", bet),
      { type: "shotLanded", won: true },
      { ...bet, outcome: "won" },
    ],
    [
      "a loss marks the bet lost",
      op("b", "longshot-bet", bet),
      { type: "shotLanded", won: false },
      { ...bet, outcome: "lost" },
    ],
    [
      "a landed bet keeps its result",
      op("b", "longshot-bet", { ...bet, outcome: "lost" }),
      { type: "shotLanded", won: true },
      undefined,
    ],
    [
      "an open has no landing",
      op("o", "longshot-open", payload),
      { type: "shotLanded", won: true },
      undefined,
    ],
    [
      "a doubler flip's landing never lands a Long shot bet",
      op("b", "longshot-bet", bet),
      { type: "flipLanded", won: true },
      undefined,
    ],
    [
      "a Long shot landing never lands a doubler flip",
      op("f", "doubler-bet", { ...payload, flip: "3", heads: true }),
      { type: "shotLanded", won: true },
      undefined,
    ],
    [
      "a Long shot row takes no memo",
      op("b", "longshot-bet", bet),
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

describe("Long shot rows", () => {
  const records = [
    op("o", "longshot-open", payload, 1_000),
    op("b", "longshot-bet", { ...bet, outcome: "won" }, 2_000),
    op("c", "longshot-claim", payload, 3_000),
  ]

  it("derives each operation's row, with its game, a bet's pot and its result", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    expect(rows.map((r) => [r.id, r.action, r.status])).toEqual([
      ["0xo", "longshot_open", "success"],
      ["0xb", "longshot_bet", "success"],
      ["0xc", "longshot_claim", "success"],
    ])
    expect(rows[1]).toMatchObject({
      game: "fragment",
      pot: 10_000_000_000_000_000_000n,
      amountAtomic: 10_000_000_000_000_000n,
      outcome: "won",
    })
    expect(rows[0]).not.toHaveProperty("pot")
  })

  it("shows every row in the feed: an open and a bet spend, a claim pays", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    const items = feedOf({ rows, operations: records }).items
    expect(
      items.map((i) => (i.kind === "tx" ? [i.tx.action, i.direction, i.contact] : [i.kind])),
    ).toEqual([
      ["longshot_claim", "in", undefined],
      ["longshot_bet", "out", undefined],
      ["longshot_open", "out", undefined],
    ])
  })
})
