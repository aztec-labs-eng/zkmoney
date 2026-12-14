// @vitest-environment node
/**
 * Backup rotations as version 1 saved them, carried to version 2 at open: each send's state and hash
 * go to its Operation, written in the same step for a send still in flight.
 */
import { describe, expect, it } from "vitest"
import { createBackupRotations, fundingLocalId } from "../../src/engine/backup/backupRotations"
import { WalletError } from "../../src/engine/errors"
import { createOperations } from "../../src/engine/operations/operations"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../src/engine/store/persistentStore"
import { BACKUP_ROTATION_KEY } from "../../src/storageMigrations/backupRotations"
import { OWNER, signedRecord, word } from "../__test-helpers__/backupRotation"

const KEY = `acct/backupRotations/${OWNER.toLowerCase()}`
const DAY = 86_400_000
const EXPIRES = 90_000_000

/** Funding `n` as version 1 saved it. */
const v1Funding = (n: number, outcome: string, over: object = {}) => ({
  attemptId: `attempt-${n}`,
  localId: fundingLocalId(`attempt-${n}`),
  sentAt: 1_000 + n,
  session: "life-0",
  expiresAtMs: 5_000,
  outcome,
  ...over,
})

/** A chunk of `amount` as version 1 saved it. */
const v1Chunk = (state: string, over: object = {}) => ({
  token: "tok",
  amount: "1000",
  state,
  ...over,
})

/** A rotation as version 1 saved it, over a signed record's other fields. */
const v1Rotation = (over: object) => ({ ...signedRecord("rerooted"), ...over })

/** The entries of a version 1 database holding `rotation` and `more`. */
const v1 = (rotation: object, more: [string, string][] = []) =>
  new Map([["acct/meta/backupRotations", "1"], [KEY, encodeRecord(rotation)], ...more])

/** The rotations and the Operations over `entries`, opened as a session opens them. */
async function opened(entries: Map<string, string>) {
  const db = openDatabase(memoryBackend(entries))
  const operations = createOperations({ db, now: () => 0 })
  const rotations = createBackupRotations({ db, after: operations.ready })
  // A refused row fails `ready`. The tests that refuse a row assert it through `rotations.get`.
  await Promise.allSettled([rotations.ready])
  return { rotations, ops: () => loadRecords(operations.view) }
}

const sent = (operationId: string, flow: string, txHash: string, startedAt: number) => ({
  operationId,
  flow,
  summary: "",
  background: true,
  startedAt,
  txHash,
  state: "sent",
})

describe("the backup rotations' version 1", () => {
  it("hands every send in flight to an Operation, and keeps each chain fact on the record", async () => {
    const entries = v1(
      v1Rotation({
        publish: {
          txHash: word(0x50),
          l2Block: 7,
          count: 2,
          lastAt: 9,
          history: [{ txHash: word(0x51), l2Block: 6, at: 8 }],
        },
        fundings: [
          v1Funding(1, "mined", { txHash: word(0x61) }),
          v1Funding(2, "swept", { txHash: word(0x62) }),
          v1Funding(3, "never-sent"),
          v1Funding(4, "pending", { txHash: word(0x64) }),
          v1Funding(5, "reverted", { txHash: word(0x65) }),
          v1Funding(6, "dead", { txHash: word(0x66) }),
          v1Funding(7, "pending", { txHash: word(0x67) }),
          v1Funding(8, "pending"),
        ],
        move: {
          runs: [
            {
              plannedAt: 1,
              m: 5,
              depositBound: false,
              chunks: [
                v1Chunk("planned"),
                v1Chunk("claimed", { claim: { id: "try-1", session: "life-0" } }),
                v1Chunk("submitted", { txHash: word(0x71), expiresAtMs: EXPIRES }),
                v1Chunk("included", {
                  txHash: word(0x72),
                  expiresAtMs: EXPIRES,
                  inclusion: { blockNumber: 9, blockHash: "0xb9" },
                  effect: "reverted",
                }),
                v1Chunk("mined", {
                  txHash: word(0x73),
                  expiresAtMs: EXPIRES,
                  inclusion: { blockNumber: 8, blockHash: "0xb8" },
                }),
              ],
            },
          ],
        },
        refunds: {
          links: [
            { link: "link-1", state: "skipped" },
            { link: "link-2", state: "submitted", txHash: word(0x81), expiresAtMs: EXPIRES },
          ],
        },
      }),
      [
        // Withdrawal rows that name their withdraw Operation, which the seventh still has.
        [
          `acct/withdrawals/${fundingLocalId("attempt-2")}`,
          encodeRecord({ operationId: "withdraw-2" }),
        ],
        [
          `acct/withdrawals/${fundingLocalId("attempt-7")}`,
          encodeRecord({ operationId: "withdraw-7" }),
        ],
        [
          "acct/operations/withdraw-7",
          encodeRecord({
            ...sent("withdraw-7", "withdraw", word(0x67), 1_007),
            background: undefined,
          }),
        ],
      ],
    )
    const { rotations, ops } = await opened(entries)
    const record = await rotations.get(OWNER)
    const kept = { attemptId: "", localId: "", session: "life-0", expiresAtMs: 5_000 }
    const carried = (n: number, over: object) => ({
      ...kept,
      attemptId: `attempt-${n}`,
      localId: fundingLocalId(`attempt-${n}`),
      ...over,
    })
    expect(record?.publish).toEqual({
      l2Block: 7,
      count: 2,
      lastAt: 9,
      history: [{ l2Block: 6, at: 8 }],
    })
    expect(record?.fundings).toEqual([
      carried(1, { operationId: `legacy-${word(0x61)}`, outcome: "mined" }),
      carried(2, { operationId: "withdraw-2", outcome: "swept" }),
      {
        attemptId: "attempt-3",
        localId: fundingLocalId("attempt-3"),
        operationId: "legacy-attempt-3",
      },
      carried(4, { operationId: `legacy-${word(0x64)}` }),
      carried(5, { operationId: `legacy-${word(0x65)}`, outcome: "reverted" }),
      carried(6, { operationId: `legacy-${word(0x66)}`, outcome: "dead" }),
      carried(7, { operationId: "withdraw-7" }),
      carried(8, { operationId: "legacy-attempt-8" }),
    ])
    expect(record?.move?.runs[0]?.chunks).toEqual([
      { token: "tok", amount: "1000" },
      { token: "tok", amount: "1000" },
      { token: "tok", amount: "1000", operationId: `legacy-${word(0x71)}`, expiresAtMs: EXPIRES },
      {
        token: "tok",
        amount: "1000",
        operationId: `legacy-${word(0x72)}`,
        expiresAtMs: EXPIRES,
        inclusion: { blockNumber: 9, blockHash: "0xb9" },
        effect: "reverted",
      },
      {
        token: "tok",
        amount: "1000",
        expiresAtMs: EXPIRES,
        inclusion: { blockNumber: 8, blockHash: "0xb8" },
        checkpointed: true,
      },
    ])
    expect(record?.refunds?.links).toEqual([
      { link: "link-1", skipped: true },
      { link: "link-2", operationId: `legacy-${word(0x81)}`, expiresAtMs: EXPIRES },
    ])
    const byId = Object.fromEntries((await ops()).map((op) => [op.operationId, op]))
    expect(byId).toEqual({
      "withdraw-7": { ...sent("withdraw-7", "withdraw", word(0x67), 1_007), background: undefined },
      [`legacy-${word(0x64)}`]: sent(`legacy-${word(0x64)}`, "withdraw", word(0x64), 1_004),
      [`legacy-${word(0x65)}`]: {
        ...sent(`legacy-${word(0x65)}`, "withdraw", word(0x65), 1_005),
        state: "failed",
        endedAt: 1_005,
      },
      [`legacy-${word(0x66)}`]: {
        ...sent(`legacy-${word(0x66)}`, "withdraw", word(0x66), 1_006),
        state: "failed",
        endedAt: 1_006,
        cause: "dropped",
      },
      [`legacy-${word(0x71)}`]: sent(
        `legacy-${word(0x71)}`,
        "backup-move",
        word(0x71),
        EXPIRES - DAY,
      ),
      [`legacy-${word(0x72)}`]: sent(
        `legacy-${word(0x72)}`,
        "backup-move",
        word(0x72),
        EXPIRES - DAY,
      ),
      [`legacy-${word(0x81)}`]: sent(
        `legacy-${word(0x81)}`,
        "backup-move",
        word(0x81),
        EXPIRES - DAY,
      ),
    })
  })

  it("leaves a row that does not read once carried as saved, with no Operation, so its reads still fail", async () => {
    const entries = v1(
      v1Rotation({
        move: {
          runs: [
            {
              plannedAt: 1,
              m: 2,
              depositBound: false,
              chunks: [
                v1Chunk("submitted", { txHash: word(0x71), expiresAtMs: EXPIRES }),
                v1Chunk("lost"),
              ],
            },
          ],
        },
      }),
    )
    const raw = entries.get(KEY)
    const { rotations, ops } = await opened(entries)
    await expect(rotations.get(OWNER)).rejects.toBeInstanceOf(WalletError)
    expect(entries.get(KEY)).toBe(raw)
    await expect(ops()).resolves.toEqual([])
  })

  it("refuses a version 1 row once the store is on version 2", async () => {
    const entries = new Map<string, string>()
    await opened(entries)
    entries.set(
      KEY,
      encodeRecord(v1Rotation({ fundings: [v1Funding(1, "pending", { txHash: word(0x61) })] })),
    )
    const { rotations } = await opened(entries)
    await expect(rotations.get(OWNER)).rejects.toBeInstanceOf(WalletError)
  })

  it("carries the blob older builds kept the same way", async () => {
    const rotation = v1Rotation({ fundings: [v1Funding(4, "pending", { txHash: word(0x64) })] })
    const entries = new Map([
      [BACKUP_ROTATION_KEY, JSON.stringify({ [OWNER.toLowerCase()]: rotation })],
    ])
    const { rotations, ops } = await opened(entries)
    expect((await rotations.get(OWNER))?.fundings).toEqual([
      {
        attemptId: "attempt-4",
        localId: fundingLocalId("attempt-4"),
        session: "life-0",
        expiresAtMs: 5_000,
        operationId: `legacy-${word(0x64)}`,
      },
    ])
    expect(await ops()).toEqual([sent(`legacy-${word(0x64)}`, "withdraw", word(0x64), 1_004)])
  })
})
