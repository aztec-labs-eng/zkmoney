// @vitest-environment node
/** The bell's sources: loaded only once every record they list is read, the backup adds included. */
import { describe, expect, it } from "vitest"
import {
  deriveNotifications,
  memoryStore,
  type BugReport,
  type FeedBase,
  type Milestones,
  type Operations,
  type PreviousMove,
  type RecordSet,
} from "@obsidion/front-core/headless"
import { notificationSources, type BellRows } from "../../src/notifications/notifications"

const EARLIER = `0x${"aa".repeat(32)}`
const MOVING: PreviousMove = { address: EARLIER, state: "moving" }
const read = <T>(records: T[]) => ({ records, loaded: true, failed: false })

async function sourcesOf(
  rotations: FeedBase["rotations"],
  previousMove: PreviousMove | "unread",
  rotationsFailed = false,
  bugReports: RecordSet<BugReport> = read([]),
) {
  const feed = {
    oldVersionWithdrawals: [],
    rotations,
    rotationsFailed,
    deposits: read([]),
    withdrawals: { records: [], hydrated: true },
    bridgeIns: { records: [], hydrated: true },
    upgrades: { items: [], recipients: new Set<string>(), loaded: true },
    moves: read([]),
    processing: new Map(),
  } as unknown as FeedBase
  const rows: BellRows = { ...read([]), links: [] }
  const milestones: Pick<Milestones, "after"> = { after: async () => true }
  const operations = {
    ended: memoryStore([]).readonly,
    running: memoryStore([]).readonly,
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
    memoryStore(bugReports).readonly,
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

  it.each<[string, RecordSet<BugReport>]>([
    ["unread", { records: [], loaded: false, failed: false }],
    ["failed", { records: [], loaded: false, failed: true }],
  ])("are not loaded while the bug reports are %s", async (_, bugReports) => {
    expect((await sourcesOf([], MOVING, false, bugReports)).loaded).toBe(false)
  })

  it("are loaded when a saved backup add cannot be read, and list no backup add", async () => {
    const sources = await sourcesOf("unread", MOVING, true)
    expect(sources.loaded).toBe(true)
    expect(sources.rotations).toBe("unread")
    const entries = deriveNotifications(sources, new Map(), Date.now())
    expect(entries.filter((entry) => entry.about.kind === "backupAdd")).toEqual([])
  })
})
