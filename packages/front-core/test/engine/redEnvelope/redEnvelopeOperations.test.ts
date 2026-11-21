/**
 * A red envelope operation is its row's only record: opening an envelope, a share this account received and the rest
 * sent back each file a row, and the feed shows them.
 */
import { describe, expect, it } from "vitest"
import { operationRows } from "../../../src/engine/operations/operations"
import {
  operationTransition,
  type OperationRecord,
  type RedEnvelopePayload,
} from "../../../src/engine/operations/operationTransition"
import { feedOf, token } from "../feedFixtures"

const payload: RedEnvelopePayload = {
  networkId: "net",
  token,
  amountAtomic: "8880000000000000000",
  envelope: "fragment",
}

const op = (operationId: string, kind: string, startedAt: number) =>
  ({
    operationId,
    flow: kind,
    summary: "",
    state: "settled",
    txHash: `0x${operationId}`,
    startedAt,
    endedAt: startedAt + 1,
    kind,
    payload,
  } as OperationRecord)

describe("red envelope rows", () => {
  const records = [
    op("o", "red-envelope-open", 1_000),
    op("s", "red-envelope-share", 2_000),
    op("r", "red-envelope-refund", 3_000),
  ]

  it("derives each operation's row, with its envelope", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    expect(rows.map((r) => [r.id, r.action, r.status])).toEqual([
      ["0xo", "red_envelope_open", "success"],
      ["0xs", "red_envelope_share", "success"],
      ["0xr", "red_envelope_refund", "success"],
    ])
    expect(rows[0]).toMatchObject({ envelope: "fragment" })
  })

  it("shows every row in the feed: an open spends, a share and the rest sent back pay", () => {
    const rows = operationRows({ records, loaded: true, failed: false }).records
    const items = feedOf({ rows, operations: records }).items
    expect(
      items.map((i) => (i.kind === "tx" ? [i.tx.action, i.direction, i.contact] : [i.kind])),
    ).toEqual([
      ["red_envelope_refund", "in", undefined],
      ["red_envelope_share", "in", undefined],
      ["red_envelope_open", "out", undefined],
    ])
  })

  it("takes no memo", () => {
    expect(operationTransition(records[0]!, { type: "noted", memo: "lunch" })).toBeUndefined()
  })
})
