/** What a saved backup rotation that fails its check tells telemetry, before the read fails. */
import { describe, expect, it, vi } from "vitest"
import {
  createBackupRotations,
  loadRecords,
  memoryBackend,
  openDatabase,
  operationIndex,
  unreadableRow,
  type BackupRotationRecord,
  type UnreadableRotationRead,
  type UnreadableRotationRow,
} from "../../../src/index.js"
import { fundingOp, OWNER } from "../../__test-helpers__/backupRotation"

const KEY = OWNER.toLowerCase()
const NS = "obsidion.acct."
const LEGACY = `${NS}obsidion_backup_rotation`
const ROW = `${NS}acct/backupRotations/${KEY}`

function rotationsOver(entries: Map<string, string>, hook?: (row: UnreadableRotationRead) => void) {
  const heard: UnreadableRotationRead[] = []
  const store = createBackupRotations({
    db: openDatabase(memoryBackend(entries)).scoped(NS),
    now: () => 0,
    onUnreadable: (row) => {
      heard.push(row)
      hook?.(row)
    },
  })
  return { store, heard }
}

/** A store opened once, so the next open reads `value` as a saved row with nothing to carry. */
async function savedRow(value: unknown) {
  const entries = new Map<string, string>()
  await rotationsOver(entries).store.ready
  entries.set(ROW, JSON.stringify(value))
  return entries
}

describe("a saved backup rotation that fails its check", () => {
  it.each<[unknown, UnreadableRotationRead]>([
    [
      { owner: KEY, phase: "funded", fundings: [{ outcome: "pending" }, { outcome: "mined" }] },
      { phase: "funded", funding: { outcome: "mined" }, unswept: false },
    ],
    [
      {
        owner: KEY,
        phase: "typo",
        fundings: [{ operationId: "withdraw-1", session: "life-1", expiresAtMs: 99 }],
      },
      {
        phase: "unknown",
        funding: { operationId: "withdraw-1", session: "life-1", expiresAtMs: 99 },
        unswept: false,
      },
    ],
    [
      { owner: KEY, phase: "installed", unswept: true, fundings: [] },
      { phase: "installed", funding: "none", unswept: true },
    ],
    [
      { owner: KEY, phase: "installed", unswept: "true", fundings: [] },
      { phase: "installed", funding: "none", unswept: undefined },
    ],
    [
      { owner: KEY, phase: "signed" },
      { phase: "signed", funding: "unknown", unswept: false },
    ],
    [
      { owner: KEY, phase: "swept", fundings: [{ outcome: "lost", operationId: 7 }] },
      { phase: "swept", funding: { outcome: "unknown" }, unswept: false },
    ],
    [
      { owner: KEY, phase: "swept", fundings: [5] },
      { phase: "swept", funding: "unknown", unswept: false },
    ],
    [null, { phase: "unknown", funding: "unknown", unswept: false }],
  ])("reports %j by what it tells of funds", async (value, row) => {
    const { store, heard } = rotationsOver(await savedRow(value))
    await expect(loadRecords(store.view)).rejects.toBeDefined()
    expect(heard).toEqual([row])
  })

  it("reports a damaged row of the older builds' blob as its carry fails", async () => {
    const text = JSON.stringify({ [KEY]: { owner: KEY, phase: "published", fundings: [] } })
    const { store, heard } = rotationsOver(new Map([[LEGACY, text]]))
    await expect(store.ready).rejects.toBeDefined()
    expect(heard).toEqual([{ phase: "published", funding: "none", unswept: false }])
  })

  it("fails the read with the damaged-row error when the hook throws, and logs the hook's", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const text = JSON.stringify({ [KEY]: null })
    const thrown = new Error("hook")
    const { store, heard } = rotationsOver(new Map([[LEGACY, text]]), () => {
      throw thrown
    })
    await expect(store.ready).rejects.toMatchObject({ code: "backupPasskey.recordDamaged" })
    expect(heard).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith("[invariant]", thrown)
    warn.mockRestore()
  })

  it("reports nothing for a write the check refuses", async () => {
    const { store, heard } = rotationsOver(new Map())
    const bad = { owner: KEY, phase: "funded" } as unknown as BackupRotationRecord
    await expect(store.apply(KEY, { type: "created", record: bad })).rejects.toBeDefined()
    expect(await loadRecords(store.view)).toEqual([])
    expect(heard).toEqual([])
  })
})

describe("what telemetry reports of a row that fails its check", () => {
  const read = (funding: UnreadableRotationRead["funding"]): UnreadableRotationRead => ({
    phase: "funded",
    funding,
    unswept: false,
  })
  const sent = { operationId: "withdraw-1", expiresAtMs: 99 }
  const op = (state: Parameters<typeof fundingOp>[1], over: Parameters<typeof fundingOp>[2] = {}) =>
    operationIndex([fundingOp(sent, state, over)])
  const NONE = operationIndex([])

  it.each<
    [
      string,
      UnreadableRotationRead["funding"],
      Parameters<typeof unreadableRow>[1],
      UnreadableRotationRow["outcome"],
    ]
  >([
    ["no funding listed", "none", NONE, "none"],
    ["fundings that do not read", "unknown", NONE, "unknown"],
    ["a funding that names no Operation", { session: "life-1" }, NONE, "unknown"],
    ["a funding finalized on L2", { ...sent, outcome: "mined" }, NONE, "mined"],
    ["a funding swept from the deposit address", { ...sent, outcome: "swept" }, NONE, "swept"],
    ["a funding finalized reverted", { ...sent, outcome: "reverted" }, undefined, "reverted"],
    ["a funding the chain passed the expiry of", { ...sent, outcome: "dead" }, NONE, "dead"],
    ["a funding whose Operations could not be read", sent, undefined, "pending"],
    ["a funding whose Operation still waits on the chain", sent, op("sent"), "pending"],
    [
      "a funding whose Operation settled, before the chain's word is saved",
      sent,
      op("settled"),
      "pending",
    ],
    ["a funding with its hash saved and its Operation gone", sent, NONE, "pending"],
    [
      "a funding this life seeded, with no Operation yet",
      { operationId: "withdraw-1", session: "life-1" },
      NONE,
      "pending",
    ],
    [
      "a funding whose Operation the network dropped, before the chain's word is saved",
      sent,
      op("failed", { cause: "dropped" }),
      "pending",
    ],
    [
      "a funding whose Operation its flow failed with the hash, before the chain's word is saved",
      sent,
      op("failed"),
      "pending",
    ],
    [
      "a funding with no hash, session or Operation",
      { operationId: "withdraw-1" },
      NONE,
      "never-sent",
    ],
    [
      "a funding whose Operation failed before its hash",
      { operationId: "withdraw-1" },
      op("failed", { txHash: undefined }),
      "never-sent",
    ],
  ])("reports %s by its join", (_, funding, ops, outcome) => {
    expect(unreadableRow(read(funding), ops)).toEqual({ phase: "funded", outcome, unswept: false })
  })
})
