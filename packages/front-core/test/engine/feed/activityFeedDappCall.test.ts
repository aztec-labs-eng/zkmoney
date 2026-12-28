/** How the activity feed lists a connected dapp's transaction: from its Operation alone. */
import { describe, expect, it } from "vitest"
import { operationRows } from "../../../src/engine/operations/operations"
import {
  operationTransition,
  type OperationRecord,
} from "../../../src/engine/operations/operationTransition"
import { NOW, feedOf } from "../feedFixtures"

const HASH = `0x${"ef".repeat(32)}`

const dappCall = (over: Partial<OperationRecord> = {}): OperationRecord =>
  ({
    operationId: "op-dapp",
    flow: "dapp-call",
    summary: "swap for app.example",
    state: "sent",
    startedAt: NOW,
    txHash: HASH,
    kind: "dapp-call",
    payload: {
      networkId: "sandbox",
      origin: "https://app.example",
      calls: [{ contract: `0x${"0a".repeat(32)}`, functionName: "swap" }],
    },
    ...over,
  } as OperationRecord)

describe("selectFeed: dapp calls", () => {
  it("lists a dapp call by its hash, pending until its Operation settles", () => {
    const items = (op: OperationRecord) =>
      feedOf({ operations: [op] }).items.filter((i) => i.kind === "dappCall")
    expect(items(dappCall())).toEqual([
      expect.objectContaining({ kind: "dappCall", id: HASH, ts: NOW, pending: true }),
    ])
    expect(items(dappCall({ state: "settled" }))).toEqual([
      expect.objectContaining({ pending: false }),
    ])
    expect(items(dappCall({ state: "failed" }))).toEqual([
      expect.objectContaining({ pending: false }),
    ])
    // Before its hash, it is listed under its operation.
    expect(items(dappCall({ state: "local", txHash: undefined }))).toEqual([
      expect.objectContaining({ id: "op-dapp", pending: true }),
    ])
  })

  it("files no transaction row for a dapp call", () => {
    const ops = { records: [dappCall()], loaded: true, failed: false }
    expect(operationRows(ops).records).toEqual([])
  })

  it("never writes a chain memo onto a dapp call", () => {
    expect(operationTransition(dappCall(), { type: "noted", memo: "hi" })).toBeUndefined()
  })
})
