import { describe, expect, it } from "vitest"
import {
  cancelledApprovalTransition,
  createCancelledApprovals,
  holdsCancelledKey,
} from "../../../src/engine/backup/cancelledApprovals"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

const OWNER = "0xAbCdEf0000000000000000000000000000001234"
const key = (byte: number) => byte.toString(16).padStart(2, "0").repeat(64)

describe("cancelledApprovalTransition", () => {
  it("adds a key once, and keeps the latest eight", () => {
    const first = cancelledApprovalTransition(undefined, {
      type: "cancelled",
      owner: OWNER,
      key: `0x${key(1).toUpperCase()}`,
    })
    expect(first).toEqual({ owner: OWNER.toLowerCase(), keys: [key(1)] })
    expect(
      cancelledApprovalTransition(first, { type: "cancelled", owner: OWNER, key: key(1) }),
    ).toBeUndefined()

    let record = first
    for (let byte = 2; byte <= 9; byte++)
      record = cancelledApprovalTransition(record, {
        type: "cancelled",
        owner: OWNER,
        key: key(byte),
      })
    expect(record?.keys).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(key))
  })
})

describe("holdsCancelledKey", () => {
  it("finds a cancelled key in an account's set, whatever its case or prefix", () => {
    const records = [{ owner: OWNER.toLowerCase(), keys: [key(0xbb)] }]
    expect(holdsCancelledKey(records, [key(0xaa), `0x${key(0xbb).toUpperCase()}`])).toBe(true)
    expect(holdsCancelledKey(records, [key(0xaa), key(0xcc)])).toBe(false)
    expect(holdsCancelledKey([], [key(0xbb)])).toBe(false)
  })
})

describe("createCancelledApprovals", () => {
  it("keeps each cancelled key across a reopen", async () => {
    const backend = memoryBackend()
    const approvals = createCancelledApprovals({ db: openDatabase(backend) })
    await approvals.ready
    await approvals.cancelled(OWNER, key(0xbb))

    const reopened = createCancelledApprovals({ db: openDatabase(backend) })
    expect(await loadRecords(reopened.view)).toEqual([
      { owner: OWNER.toLowerCase(), keys: [key(0xbb)] },
    ])
  })
})
