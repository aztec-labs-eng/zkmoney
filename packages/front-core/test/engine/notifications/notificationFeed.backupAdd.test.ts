// @vitest-environment node
/** A backup add's bell entry: live on the tracker's step, then how the add ended. */
import { describe, expect, it } from "vitest"
import {
  createBackupRotations,
  fundingLocalId,
  type BackupRotationRecord,
} from "../../../src/engine/backup/backupRotations"
import {
  deriveNotifications,
  type NotificationSources,
} from "../../../src/engine/notifications/notificationFeed"
import { createOperations } from "../../../src/engine/operations/operations"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../../src/engine/store/persistentStore"
import {
  funding,
  fundingOp,
  OWNER,
  signedRecord,
  word,
} from "../../__test-helpers__/backupRotation"

const NOW = 1_800_000_000_000

const sources = (
  rotations: NotificationSources["rotations"],
  records: readonly OperationRecord[] = [],
): NotificationSources => ({
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  bugReports: [],
  bridgeIns: { records: [], hydrated: true },
  deposits: { records: [], hydrated: true },
  withdrawals: { records: [], hydrated: true },
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: [],
  processing: new Map(),
  registrations: [],
  requests: [],
  operations: { ended: [], running: [], records },
  loaded: true,
  rotations,
})

const entryOf = (record: BackupRotationRecord, records: readonly OperationRecord[] = []) => {
  const entries = deriveNotifications(sources([record], records), new Map(), NOW)
  expect(entries).toHaveLength(1)
  return entries[0]!
}

const at = (phase: BackupRotationRecord["phase"], over: Partial<BackupRotationRecord> = {}) =>
  signedRecord(phase, { createdAt: 10, updatedAt: 20, ...over })

describe("a backup add's bell entry", () => {
  it.each<[string, BackupRotationRecord, 2 | 3 | 4]>([
    ["created", at("created"), 2],
    ["signed", at("signed"), 2],
    ["published, nothing sent", at("published"), 2],
    ["published, its funding sent", at("published", { fundings: [funding()] }), 3],
    ["funded", at("funded"), 3],
    ["swept", at("swept"), 3],
    ["installed", at("installed"), 3],
    ["rerooted", at("rerooted"), 4],
    ["moved", at("moved"), 4],
  ])("runs live on the tracker's step while %s", (_, record, step) => {
    const entry = entryOf(record)
    expect(entry).toMatchObject({
      id: "backup-add:attempt-1:live",
      about: { kind: "backupAdd", step },
      pending: true,
      severity: "info",
      timestampMs: 10,
      target: { type: "backup.add" },
    })
    expect(entry.about).not.toHaveProperty("outcome")
  })

  it.each<[string, BackupRotationRecord, string, string, "success" | "error"]>([
    ["done", at("done"), "protected", "backup-add:attempt-1", "success"],
    ["recovered", at("recovered"), "stopped", "backup-add:attempt-1", "error"],
    ["in conflict", at("conflict"), "stopped", "backup-add:attempt-1", "error"],
  ])("ends once %s, on an id of its own that rings once", (_, record, outcome, id, severity) => {
    expect(entryOf(record)).toMatchObject({
      id,
      about: { kind: "backupAdd", outcome },
      pending: false,
      severity,
      settledAt: 20,
    })
  })

  it("ends once held for attention, on one id per hold however often the record saves", () => {
    const held = (over: Partial<BackupRotationRecord>) =>
      entryOf(at("attention", { attention: "stranded", suspended: "funded", heldAt: 15, ...over }))
    expect(held({})).toMatchObject({
      id: "backup-add:attempt-1:attention:15",
      about: { kind: "backupAdd", outcome: "attention" },
      pending: false,
      severity: "error",
      timestampMs: 15,
      settledAt: 15,
    })
    expect(held({ updatedAt: 99 }).id).toBe("backup-add:attempt-1:attention:15")
    expect(held({ heldAt: 50 }).id).toBe("backup-add:attempt-1:attention:50")
    // A record held before holds were stamped keeps its attempt's time.
    expect(held({ heldAt: undefined }).id).toBe("backup-add:attempt-1:attention:10")
  })

  it("lists nothing while the adds are unread", () => {
    expect(deriveNotifications(sources("unread"), new Map(), NOW)).toEqual([])
  })

  it("keeps an attention state on the step it stopped", () => {
    const held = at("attention", { attention: "stranded", suspended: "funded" })
    expect(entryOf(held).about).toMatchObject({ step: 3 })
  })
})

describe("what a running add waits on", () => {
  const waiting = (record: BackupRotationRecord, records: OperationRecord[] = []) =>
    (entryOf(record, records).about as { waiting?: string }).waiting

  it("waits on the user at the approval, at the payment, and at a send the pay did not cover", () => {
    expect(waiting(at("created"))).toBe("you")
    expect(waiting(at("published"))).toBe("you")
    const chunk = { state: "planned" }
    expect(waiting(at("moved", { move: { runs: [{ chunks: [chunk] }] } } as never))).toBe("you")
  })

  it("names a network past its time, and waits on nothing before", () => {
    const sent = funding()
    const fresh = fundingOp(sent, "sent", { startedAt: NOW - 60_000 })
    expect(waiting(at("funded", { fundings: [sent] }), [fresh])).toBeUndefined()
    expect(waiting(at("funded", { fundings: [sent] }), [fundingOp(sent)])).toBe("delayed")
  })

  it("names a network once a sent funding's Operation is gone", () => {
    expect(waiting(at("funded", { fundings: [funding()] }))).toBe("delayed")
  })

  it("keeps a sweep route that is not paying live, as a delay", () => {
    const parked = at("attention", {
      attention: "route",
      suspended: "funded",
      fundings: [funding()],
    })
    expect(entryOf(parked, [fundingOp(funding())])).toMatchObject({
      id: "backup-add:attempt-1:live",
      pending: true,
      about: { step: 3, waiting: "delayed" },
    })
  })
})

describe("a pay saved while it was in flight, once the version 2 step carried it", () => {
  /** An add whose pay version 1 saved as `outcome`, opened as a session opens it. */
  async function carried(phase: BackupRotationRecord["phase"], outcome: "pending" | "reverted") {
    const pay = {
      attemptId: "attempt-1",
      localId: fundingLocalId("attempt-1"),
      sentAt: NOW - 60_000,
      session: "life-0",
      expiresAtMs: NOW + 60_000,
      outcome,
      txHash: word(0x64),
    }
    const saved = encodeRecord({ ...at(phase), fundings: [pay] })
    const db = openDatabase(
      memoryBackend(
        new Map([
          ["acct/meta/backupRotations", "1"],
          [`acct/backupRotations/${OWNER.toLowerCase()}`, saved],
        ]),
      ),
    )
    const operations = createOperations({ db, now: () => NOW })
    const rotations = createBackupRotations({ db, after: operations.ready })
    await rotations.ready
    return { record: (await rotations.get(OWNER))!, ops: await loadRecords(operations.view) }
  }

  it("reads a pending pay as sent, on the funding step, and waits on nothing while it is young", async () => {
    const { record, ops } = await carried("funded", "pending")
    expect(ops).toMatchObject([{ background: true, state: "sent" }])
    expect(entryOf(record, ops).about).toEqual({ kind: "backupAdd", step: 3 })
  })

  it("reads a reverted pay as failed, on the payment step, waiting on the user", async () => {
    const { record, ops } = await carried("published", "reverted")
    expect(ops).toMatchObject([{ background: true, state: "failed" }])
    expect(entryOf(record, ops).about).toEqual({ kind: "backupAdd", step: 2, waiting: "you" })
  })
})
