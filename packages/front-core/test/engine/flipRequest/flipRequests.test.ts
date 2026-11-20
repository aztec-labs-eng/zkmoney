import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import {
  createFlipRequests,
  flipRequestRows,
  type FlipRequestRecord,
} from "../../../src/engine/flipRequest/flipRequests"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import { loadRecords, type RecordSet } from "../../../src/engine/store/persistentStore"

const NS = "obsidion.ns."
const CURRENT = `0x${"0c".repeat(32)}`

const record = (requestId: string, createdAt: number, extra: Partial<FlipRequestRecord> = {}) => ({
  requestId,
  fragment: `fragment-${requestId}`,
  url: `https://wallet.zk.money/pay/alice#fragment-${requestId}`,
  amountAtomic: "20000000",
  classId: CURRENT,
  createdAt,
  ...extra,
})

function open(backend: MemoryBackend) {
  return createFlipRequests({ db: openDatabase(backend).scoped(NS) })
}

describe("createFlipRequests", () => {
  it("keeps a request's link across a reopen, one record per request", async () => {
    const backend = memoryBackend()
    const requests = open(backend)
    await requests.ready
    await requests.put(record("0x1", 1_000, { operationId: "op-1" }))
    await requests.put(record("0x1", 2_000, { operationId: "op-1" }))

    const reopened = open(backend)
    await reopened.ready
    expect(await loadRecords(reopened.view)).toEqual([
      record("0x1", 2_000, { operationId: "op-1" }),
    ])
  })
})

describe("flipRequestRows", () => {
  const set = <T>(records: T[]): RecordSet<T> => ({ records, loaded: true, failed: false })
  const op = (operationId: string, state: OperationRecord["state"]) =>
    ({
      operationId,
      flow: "flip-request-open",
      summary: "",
      state,
      startedAt: 0,
    } as OperationRecord)

  it("lists the newest request first, and marks one of another class", () => {
    const rows = flipRequestRows(
      set([record("0xa", 1_000), record("0xb", 2_000, { classId: `0x${"0d".repeat(32)}` })]),
      set([]),
      CURRENT.toUpperCase(),
    )
    expect(rows.map((r) => [r.record.requestId, r.current])).toEqual([
      ["0xb", false],
      ["0xa", true],
    ])
  })

  it("marks a request still opening, and leaves off one whose opening failed", () => {
    const rows = flipRequestRows(
      set([
        record("0xa", 1_000, { operationId: "sent" }),
        record("0xb", 2_000, { operationId: "failed" }),
        record("0xc", 3_000, { operationId: "settled" }),
      ]),
      set([op("sent", "sent"), op("failed", "failed"), op("settled", "settled")]),
      CURRENT,
    )
    expect(rows.map((r) => [r.record.requestId, r.opening])).toEqual([
      ["0xc", false],
      ["0xa", true],
    ])
  })
})
