import { beforeEach, describe, expect, it, vi } from "vitest"
import { UpgradeActivity, type MetadataMigrationRecord } from "@obsidion/front-core"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { setActiveStorageId } from "../src/platform/storage/activeStorage"
import { walletStorage } from "../src/platform/storage/walletStorage"
import { fireEvent } from "../src/lib/analytics"
import {
  reportUpgradeFunnel,
  upgradeFunnelLatch,
  upgradeTransitions,
  type UpgradeFunnelRun,
} from "../src/features/migration/upgradeFunnel"

vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fireEvent: vi.fn(),
}))

const RUN = "metadata-migration/0xcurrent/0xold/0xaccount"

function record(over: Partial<MetadataMigrationRecord> = {}): MetadataMigrationRecord {
  return {
    id: RUN,
    binding: "binding",
    phase: "preparing",
    allowance: "unknown",
    startedAt: 1_000_000,
    ...over,
  }
}

const run = (over: Partial<MetadataMigrationRecord> = {}, batches = 2): UpgradeFunnelRun => ({
  key: RUN,
  record: record(over),
  batches,
})

describe("upgradeTransitions", () => {
  it("reports each step once, the later ones timed from the start", () => {
    const started = upgradeTransitions([run()], {})
    expect(started.events).toEqual([{ event: "upgrade_started", props: {} }])
    expect(upgradeTransitions([run()], started.next).events).toEqual([])

    const arriving = run({
      phase: "arriving",
      arrivingAt: 1_600_400,
      approvals: { approved: 3, total: 3 },
    })
    const sent = upgradeTransitions([arriving], started.next)
    expect(sent.events).toEqual([
      { event: "upgrade_arriving", props: { elapsed_s: 600, batches: 2, approvals: 3 } },
    ])

    const done = run({
      phase: "done",
      arrivingAt: 1_600_400,
      doneAt: 3_400_000,
      approvals: { approved: 3, total: 3 },
    })
    const finished = upgradeTransitions([done], sent.next)
    expect(finished.events).toEqual([
      { event: "upgrade_done", props: { elapsed_s: 2_400, batches: 2, approvals: 3 } },
    ])
    expect(upgradeTransitions([done], finished.next).events).toEqual([])
  })

  it("reports every step at once for a run first seen finished", () => {
    const done = run({ phase: "done", arrivingAt: 2_000_000, doneAt: 2_000_000 })
    expect(upgradeTransitions([done], {}).events.map((e) => e.event)).toEqual([
      "upgrade_started",
      "upgrade_arriving",
      "upgrade_done",
    ])
  })

  it("keeps a finished run's mark when new funds move it again", () => {
    const again = run({ phase: "recovering", arrivingAt: 2_000_000, doneAt: 3_000_000 })
    expect(upgradeTransitions([again], { [RUN]: "done" }).events).toEqual([])
  })

  it("skips a run started before the stamps and forgets runs no longer listed", () => {
    const legacy = run({ startedAt: undefined, phase: "done", doneAt: 2_000_000 })
    const { events, next } = upgradeTransitions([legacy], { gone: "done" })
    expect(events).toEqual([])
    expect(next).toEqual({})
  })
})

describe("reportUpgradeFunnel", () => {
  beforeEach(() => {
    vi.mocked(fireEvent).mockClear()
  })

  const runsOf = async (runs: [string, MetadataMigrationRecord][]) => {
    await webStorage.setItem("metadata-migration/runs", JSON.stringify(runs.map(([key]) => key)))
    for (const [key, value] of runs) await webStorage.setItem(key, JSON.stringify(value))
  }

  it("reports each step of a run once, across a reload", async () => {
    const activity = UpgradeActivity.get(webStorage)
    const page = upgradeFunnelLatch()
    await runsOf([[RUN, record()]])
    await reportUpgradeFunnel(activity, page)
    await reportUpgradeFunnel(activity, page)
    expect(vi.mocked(fireEvent).mock.calls.map(([event]) => event)).toEqual(["upgrade_started"])

    await runsOf([[RUN, record({ phase: "done", arrivingAt: 1_060_000, doneAt: 1_120_000 })]])
    await reportUpgradeFunnel(activity, page)
    expect(vi.mocked(fireEvent).mock.calls.slice(1)).toEqual([
      ["upgrade_arriving", { elapsed_s: 60, batches: 0, approvals: undefined }],
      ["upgrade_done", { elapsed_s: 120, batches: 0, approvals: undefined }],
    ])

    // A reload starts with no page memory: the marks come from storage.
    await reportUpgradeFunnel(activity, upgradeFunnelLatch())
    expect(fireEvent).toHaveBeenCalledTimes(3)
  })

  it("counts no batches for a live source, whose withdrawals are not refund batches", async () => {
    const page = upgradeFunnelLatch()
    const live = record({
      phase: "done",
      plan: JSON.stringify({ sourceState: "live" }),
      arrivingAt: 1_060_000,
      doneAt: 1_120_000,
    })
    await runsOf([[RUN, live]])
    await reportUpgradeFunnel(UpgradeActivity.get(webStorage), page)
    expect(vi.mocked(fireEvent).mock.calls.at(-1)).toEqual([
      "upgrade_done",
      { elapsed_s: 120, batches: undefined, approvals: undefined },
    ])
  })

  it("leaves another account's marks alone when the account changes mid-report", async () => {
    const switchTo = async (id: string) => {
      setActiveStorageId(id)
      await walletStorage.flush()
    }
    const activity = UpgradeActivity.get(webStorage)
    const page = upgradeFunnelLatch()
    const other = "metadata-migration/0xcurrent/0xold/0xother"
    await switchTo("b")
    await runsOf([
      [other, record({ id: other, phase: "done", arrivingAt: 1_060_000, doneAt: 1_120_000 })],
    ])
    await reportUpgradeFunnel(activity, page)
    expect(fireEvent).toHaveBeenCalledTimes(3)

    await switchTo("a")
    await runsOf([[RUN, record()]])
    // The report reads account a's runs, then waits its turn while the session moves to b.
    let release!: () => void
    void navigator.locks.request(
      "funnel:analytics.upgradeFunnel",
      () => new Promise<void>((r) => (release = r)),
    )
    const report = reportUpgradeFunnel(activity, page)
    await switchTo("b")
    release()
    await report

    vi.mocked(fireEvent).mockClear()
    await reportUpgradeFunnel(activity, upgradeFunnelLatch())
    expect(fireEvent).not.toHaveBeenCalled()
  })
})
