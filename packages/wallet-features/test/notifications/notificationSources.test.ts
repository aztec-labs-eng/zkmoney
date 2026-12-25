// @vitest-environment node
/**
 * The bell's sources: loaded only once every record they list is read, the backup adds included.
 * The rows it reads them from: read only while subscribed.
 */
import { describe, expect, it } from "vitest"
import {
  deriveNotifications,
  memoryStore,
  withdrawalRecord,
  type ContactDirectory,
  type ContactRow,
  type FeedBase,
  type Milestones,
  type Notifications,
  type OperationRecord,
  type Operations,
  type Paylinks,
  type PreviousMove,
  type RecordSet,
  type Transaction,
  type Transfers,
  type WithdrawalBurnFields,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { bellRows, notificationSources, type BellRows } from "../../src/notifications/notifications"
import {
  funding,
  fundingOp,
  signedRecord,
} from "../../../front-core/test/__test-helpers__/backupRotation"

const EARLIER = `0x${"aa".repeat(32)}`
const MOVING: PreviousMove = { address: EARLIER, state: "moving" }
const read = <T>(records: T[]) => ({ records, loaded: true, failed: false })
const NOW = 1_800_000_000_000

async function sourcesOf(
  rotations: FeedBase["rotations"],
  previousMove: PreviousMove | undefined | "unread",
  rotationsFailed = false,
  ops: OperationRecord[] = [],
  requestsLoaded = true,
  contacts: ContactDirectory = { contacts: [], hydrated: true, failed: false },
  withdrawals: WithdrawalRecord[] = [],
) {
  const feed = {
    oldVersionWithdrawals: [],
    rotations,
    rotationsFailed,
    deposits: read([]),
    withdrawals: { records: withdrawals, hydrated: true },
    bridgeIns: { records: [], hydrated: true },
    upgrades: { items: [], recipients: new Set<string>(), loaded: true },
    moves: read([]),
    processing: new Map(),
    operations: read(ops),
  } as unknown as FeedBase
  const rows: BellRows = { ...read([]), links: [] }
  const milestones: Pick<Milestones, "after"> = { after: async () => true }
  // Listed as the operations list them: background ones are left out.
  const listed = ops.filter((op) => !op.background)
  const operations = {
    ended: memoryStore(listed.filter((op) => op.endedAt !== undefined)).readonly,
    running: memoryStore(listed.filter((op) => op.endedAt === undefined)).readonly,
  } as unknown as Pick<Operations, "ended" | "running">
  const sources = notificationSources(
    memoryStore(feed).readonly,
    memoryStore(rows).readonly,
    memoryStore({ value: null, loaded: true }).readonly,
    milestones,
    memoryStore(read([])).readonly,
    operations,
    memoryStore<string | undefined>(undefined).readonly,
    memoryStore<PreviousMove | undefined | "unread">(previousMove).readonly,
    { view: memoryStore([]).readonly, loaded: memoryStore(requestsLoaded).readonly },
    memoryStore(contacts).readonly,
  )
  sources.subscribe(() => {})
  await Promise.resolve()
  return sources.get()
}

describe("the bell's sources", () => {
  it("are loaded once the backup adds and the earlier address's move are read", async () => {
    expect(await sourcesOf([], MOVING)).toMatchObject({
      loaded: true,
      rotations: [],
      previousMove: MOVING,
    })
  })

  it.each<[string, FeedBase["rotations"], PreviousMove | "unread"]>([
    ["the backup adds are unread", "unread", MOVING],
    ["the earlier address's move is unread", [], "unread"],
  ])("are not loaded while %s, and list them as unread, never none", async (_, rotations, move) => {
    const sources = await sourcesOf(rotations, move)
    expect(sources.loaded).toBe(false)
    expect(sources.rotations).toEqual(rotations)
    expect(sources.previousMove).toEqual(move === "unread" ? undefined : move)
  })

  it("are not loaded while the requests are unread, so a share already owed never rings as new", async () => {
    expect((await sourcesOf([], MOVING, false, [], false)).loaded).toBe(false)
  })

  it("name the contacts the user added once they are read, and none before or after a failed read", async () => {
    const row = (tag: string, autoAdded?: true): ContactRow => ({
      id: tag,
      tag,
      name: tag,
      address: "0x01",
      addressKind: "aztec-l2",
      ...(autoAdded && { autoAdded }),
    })
    const read = (hydrated: boolean, failed: boolean) =>
      sourcesOf([], MOVING, false, [], true, {
        contacts: [row("Honk"), row("passerby", true)],
        hydrated,
        failed,
      })
    expect(await read(true, false)).toMatchObject({ loaded: true, contactTags: new Set(["honk"]) })
    expect(await read(false, false)).toMatchObject({ loaded: false, contactTags: new Set() })
    expect(await read(true, true)).toMatchObject({ loaded: true, contactTags: new Set() })
  })

  it("are loaded when a saved backup add cannot be read, and list no backup add", async () => {
    const sources = await sourcesOf("unread", MOVING, true)
    expect(sources.loaded).toBe(true)
    expect(sources.rotations).toBe("unread")
    const entries = deriveNotifications(sources, new Map(), Date.now())
    expect(entries.filter((entry) => entry.about.kind === "backupAdd")).toEqual([])
  })

  it.each([
    ["a fresh pay", false],
    ["a pay the version 2 step carried in the background", true],
  ])("hold every operation, so a backup add reads %s once sent", async (_, background) => {
    const pay = funding()
    const sent = fundingOp(pay, "sent", { startedAt: NOW - 60_000, background })
    const sources = await sourcesOf([signedRecord("funded", { fundings: [pay] })], MOVING, false, [
      sent,
    ])
    expect(sources.operations.running).toEqual([])
    const adds = deriveNotifications(sources, new Map(), NOW).filter(
      (entry) => entry.about.kind === "backupAdd",
    )
    expect(adds.map((entry) => entry.about)).toEqual([{ kind: "backupAdd", step: 3 }])
  })
})

describe("a withdrawal in flight", () => {
  const txHash = `0x${"2a".repeat(32)}` as const
  const op: OperationRecord = {
    operationId: "op-burn",
    flow: "withdraw",
    summary: "$25",
    state: "local",
    startedAt: NOW,
  }
  const burn = (over: Partial<WithdrawalBurnFields>) =>
    withdrawalRecord({
      localId: "w1",
      operationId: op.operationId,
      recipient: "0x1234567890abcdef1234567890abcdef12345678",
      amount: "25",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: NOW,
      ...over,
    } as WithdrawalBurnFields)

  it.each<[string, OperationRecord, WithdrawalRecord, string]>([
    ["its operation before its burn is sent", op, burn({}), "operation"],
    [
      "its record once its burn is sent",
      { ...op, state: "sent", txHash },
      burn({ l2TxHash: txHash }),
      "record",
    ],
    [
      "its record once its burn mined",
      { ...op, state: "sent", txHash },
      burn({ l2TxHash: txHash, phase: "l2_mined" }),
      "record",
    ],
  ])("has one row, %s", async (_, operation, record, row) => {
    const sources = await sourcesOf([], undefined, false, [operation], true, undefined, [record])
    const entries = deriveNotifications(sources, new Map(), NOW)
    expect([
      ...sources.operations.running.map(() => "operation"),
      ...entries.map(({ about }) => (about.kind === "bridgeLive" ? "record" : about.kind)),
    ]).toEqual([row])
  })
})

describe("the bell's rows", () => {
  it("are read only while subscribed, and read afresh on the next subscribe", async () => {
    const receive = (id: string) => ({ id } as unknown as Transaction)
    const transferRows = memoryStore<RecordSet<Transaction>>(read([receive("0x1")]))
    const transfers = { where: () => transferRows.readonly } as unknown as Pick<Transfers, "where">
    const paylinks = { where: () => memoryStore(read([])).readonly } as unknown as Pick<
      Paylinks,
      "where"
    >
    const unread = memoryStore(read([])).readonly as unknown as Notifications["unread"]
    const rows = bellRows(
      transfers,
      paylinks,
      { unread },
      memoryStore(read([])).readonly,
      () => NOW,
    )
    const ids = () => rows.get().records.map((row) => row.id)

    expect(rows.get().loaded).toBe(false)
    const stop = rows.subscribe(() => {})
    expect(ids()).toEqual(["0x1"])
    stop()
    expect(rows.get().loaded).toBe(false)

    transferRows.set(read([receive("0x2"), receive("0x1")]))
    const again = rows.subscribe(() => {})
    expect(ids()).toEqual(["0x2", "0x1"])
    again()
  })
})
