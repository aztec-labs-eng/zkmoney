/** The backup passkey funnel: each step an attempt reaches is reported once, from its saved record. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { testDemo } from "../../support/demo"
import {
  createBackupFunnel,
  memoryBackend,
  openDatabase,
  operationIndex,
  type BackupRotationRecord,
} from "@obsidion/front-core"
import type { AccountHistory } from "@obsidion/wallet-features/flows/backupPasskey/accountHistory"
import type { OpenEntryBlock } from "@obsidion/wallet-features/backupPasskey/backupPasskeyEntry"
import type { BackupAddState } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import type { PreviousMoveOutcome } from "@obsidion/wallet-features/flows/backupPasskey/previousAccountWatcher"
import { createdRecord, sent as funding } from "../../support/backupAdd"
import { currentSession } from "../../../src/session/currentSession"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
const { createAnalytics } = await import("../../../src/lib/analytics")
const { captureLanding } = await import("../../../src/lib/trafficSource")
const analytics = createAnalytics(captureLanding(Date.now()), testDemo())
const { testErrors } = await import("../../support/errors")
const { telemetry } = (await import("../../../src/app/browserHost")).browserHost(
  currentSession(),
  analytics,
  testErrors().report,
)
const { backupTransitions, reportAddChecked, reportAddTapped, reportDelayed, reportMoveEnded } =
  await import("@obsidion/wallet-features/flows/backupPasskey/backupFunnel")

/** Each event sent, as `[event, props]`, without the viewport every event carries. */
const sent = () =>
  fetchSpy.mock.calls.map(([, init]) => {
    const { event, props } = JSON.parse(String(init?.body))
    delete props.viewport
    return [event, props]
  })

beforeEach(() => {
  analytics.bindConsent(() => true)
  fetchSpy.mockClear()
})

const at = (phase: BackupRotationRecord["phase"], updatedAt: number, over = {}) =>
  createdRecord({ phase, createdAt: 1_000, updatedAt, ...over })

/** No Operations: the records' fundings read as they are saved. */
const NONE = operationIndex([])

const phases = (events: ReturnType<typeof backupTransitions>["events"]) =>
  events.map(({ event, props }) => ({ event, ...props }))

describe("backupTransitions", () => {
  it("reports each step once as it is reached, timed from the start and the step before", () => {
    const signed = backupTransitions([at("signed", 2_000)], {}, NONE)
    expect(phases(signed.events)).toEqual([
      {
        event: "backup_rotation_phase",
        phase: "signed",
        since_start_ms: 1_000,
        prev_phase_ms: 1_000,
      },
    ])
    const published = backupTransitions([at("published", 5_000)], signed.next, NONE)
    expect(phases(published.events)).toEqual([
      {
        event: "backup_rotation_phase",
        phase: "published",
        since_start_ms: 4_000,
        prev_phase_ms: 3_000,
      },
    ])
    expect(backupTransitions([at("published", 9_000)], published.next, NONE).events).toEqual([])
  })

  it("reports the steps a closed tab missed in order, timing only the one it stands at", () => {
    const { events } = backupTransitions(
      [at("moved", 60_000, { installed: { blockHash: "0x" } })],
      {},
      NONE,
    )
    expect(phases(events)).toEqual([
      { event: "backup_rotation_phase", phase: "signed" },
      { event: "backup_rotation_phase", phase: "published" },
      { event: "backup_rotation_phase", phase: "installed" },
      { event: "backup_rotation_phase", phase: "rerooted" },
      { event: "backup_rotation_phase", phase: "moved", since_start_ms: 59_000 },
    ])
  })

  it("reports an attention once with its reason, and nothing when the attempt returns", () => {
    const funded = backupTransitions([at("funded", 3_000)], {}, NONE).next
    const parked = at("attention", 4_000, { attention: "route", suspended: "funded" })
    const attention = backupTransitions([parked], funded, NONE)
    expect(phases(attention.events)).toEqual([
      {
        event: "backup_rotation_phase",
        phase: "attention",
        attention: "route",
        since_start_ms: 3_000,
        prev_phase_ms: 1_000,
      },
    ])
    expect(backupTransitions([at("funded", 5_000)], attention.next, NONE).events).toEqual([])
  })

  it("times the step after an attention from the phase before it", () => {
    const funded = backupTransitions([at("funded", 3_000)], {}, NONE).next
    const parked = at("attention", 4_000, { attention: "route", suspended: "funded" })
    const paused = backupTransitions([parked], funded, NONE).next
    const { events } = backupTransitions([at("swept", 10_000)], paused, NONE)
    expect(phases(events)).toEqual([
      {
        event: "backup_rotation_phase",
        phase: "swept",
        since_start_ms: 9_000,
        prev_phase_ms: 7_000,
      },
    ])
  })

  it("reports the steps a side path's saved facts show, though no page saw them", () => {
    const published = backupTransitions([at("published", 2_000)], {}, NONE).next
    const installed = at("installed", 9_000, { ...funding(), installed: { blockHash: "0x" } })
    expect(phases(backupTransitions([installed], published, NONE).events)).toEqual([
      { event: "backup_rotation_phase", phase: "funded" },
      { event: "backup_rotation_phase", phase: "installed", since_start_ms: 8_000 },
    ])

    const recovered = at("recovered", 2_000, { publish: { count: 1, history: [] }, ...funding() })
    expect(phases(backupTransitions([recovered], {}, NONE).events)).toEqual([
      { event: "backup_rotation_phase", phase: "signed" },
      { event: "backup_rotation_phase", phase: "published" },
      { event: "backup_rotation_phase", phase: "funded" },
      { event: "backup_rotation_phase", phase: "recovered", since_start_ms: 1_000 },
      { event: "backup_recovery", state: "recovered", extra: false },
    ])
  })
})

describe("reportDelayed", () => {
  it("reports each delay once per attempt, in this session and the next", async () => {
    const entries = new Map<string, string>()
    const funnel = () => createBackupFunnel({ db: openDatabase(memoryBackend(entries)) })
    const record = at("funded", 2_000)
    await reportDelayed(telemetry, funnel(), record, "late")
    await reportDelayed(telemetry, funnel(), record, "late")
    await reportDelayed(telemetry, funnel(), record, "route")
    expect(sent()).toEqual([
      ["backup_delayed", { delay: "late", phase: "funded" }],
      ["backup_delayed", { delay: "route", phase: "funded" }],
    ])
  })
})

const open = (block: OpenEntryBlock): OpenEntryBlock => block
const balance = open({ id: "balance", need: 2n, have: 1n, done: false, action: "deposit" })
const route = open({ id: "route", done: false })
const savings = open({ id: "savings", done: false, action: "savings" })
const withdrawal = open({ id: "withdrawal", done: false, action: "activity" })

describe("reportAddTapped", () => {
  it("reports the tap alone, with nothing about the add", () => {
    reportAddTapped(telemetry)
    expect(sent()).toEqual([["backup_add_tapped", {}]])
  })
})

describe("reportAddChecked", () => {
  it.each<[string, BackupAddState, Record<string, string> | undefined]>([
    ["checking", { kind: "checking" }, undefined],
    ["ready", { kind: "ready", links: 3 }, { entry: "ready", links: "2+" }],
    [
      "a short balance alone",
      { kind: "blocked", screen: "blocked", block: balance, blocks: [balance] },
      { entry: "low_balance", block: "balance", blocks: "1" },
    ],
    [
      "three conditions",
      {
        kind: "blocked",
        screen: "blocked",
        block: savings,
        blocks: [savings, withdrawal, balance],
      },
      { entry: "blocked", block: "savings", blocks: "3+" },
    ],
    [
      "no route",
      { kind: "blocked", screen: "unavailable", block: route, blocks: [route, balance] },
      { entry: "unavailable", block: "route", blocks: "2" },
    ],
  ])("%s", (_, add, props) => {
    reportAddChecked(telemetry, add)
    expect(sent()).toEqual(props ? [["backup_add_checked", props]] : [])
  })
})

const history = (
  status: Extract<AccountHistory, { kind: "rotation" }>["status"],
): AccountHistory => ({
  kind: "rotation",
  earlier: "0xold",
  status,
})
const found = (over = {}) => history({ kind: "found", held: [], ...over })

describe("reportMoveEnded", () => {
  it.each<[string, PreviousMoveOutcome, AccountHistory]>([
    ["moved", { kind: "done" }, history({ kind: "moved" })],
    ["partial", { kind: "stopped" }, found({ rows: [{ kind: "main", state: "partial" }] })],
    ["declined", { kind: "stopped" }, found({ action: "move" })],
    ["failed", { kind: "failed", error: new Error("x") }, found({ note: "failed" })],
    ["stuck", { kind: "refused", reason: "spend", amount: 1n }, found({ note: "stuck" })],
    ["refused", { kind: "refused", reason: "spend", amount: 1n }, found({ note: "refused" })],
  ])("%s", (ended, outcome, after) => {
    reportMoveEnded(telemetry, outcome, after, 2)
    expect(sent()).toEqual([["account_history_move_ended", { outcome: ended, approvals: "2-3" }]])
  })
})
