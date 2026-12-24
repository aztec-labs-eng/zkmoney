import { describe, expect, it } from "vitest"
import type { MetadataMigrationPhase } from "@obsidion/front-core/headless"
import { queueProgress, upgradeSteps } from "../../src/cutover/upgradeProgress"

const run = (phase: MetadataMigrationPhase) => ({ phase })

describe("the ring over a queued upgrade", () => {
  it("never moves back as the queue approves, proves and sends one run after the other", () => {
    const steps: [MetadataMigrationPhase[], number][] = [
      [["preparing", "preparing"], 0],
      [["preparing", "preparing"], 1],
      [["broadcasting", "preparing"], 2],
      [["broadcasting", "preparing"], 3],
      [["broadcasting", "broadcasting"], 3],
      [["awaitingMessages", "broadcasting"], 3],
      [["recovering", "broadcasting"], 3],
      [["arriving", "broadcasting"], 3],
      [["arriving", "waiting"], 3],
      [["arriving", "recovering"], 3],
      [["arriving", "arriving"], 3],
    ]
    const percents = steps.map(
      ([phases, approved]) => queueProgress(phases.map(run), { approved, total: 3 }).percent,
    )
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
    expect(percents).toEqual([1, 11, 21, 31, 33, 36, 52, 59, 68, 78, 85])
  })

  it("shows the upgrade's approvals while a run has yet to approve", () => {
    expect(queueProgress([run("arriving"), null], { approved: 1, total: 3 }).percent).toBe(11)
  })
})

describe("the Upgrading page's steps", () => {
  /** The run that updates the account, then an old version's, which moves only funds. */
  const queue = (update: MetadataMigrationPhase, funds: MetadataMigrationPhase) =>
    upgradeSteps([
      { phase: update, updates: true },
      { phase: funds, updates: false },
    ])

  it.each<[MetadataMigrationPhase, MetadataMigrationPhase, ReturnType<typeof upgradeSteps>]>([
    ["preparing", "preparing", ["active", "todo", "todo"]],
    ["broadcasting", "broadcasting", ["active", "todo", "todo"]],
    // The old version's funds leave while Ethereum has yet to run the account's update.
    ["awaitingMessages", "recovering", ["active", "todo", "todo"]],
    ["awaitingMessages", "arriving", ["active", "todo", "todo"]],
    ["done", "broadcasting", ["done", "active", "todo"]],
    ["done", "waiting", ["done", "active", "todo"]],
    ["done", "recovering", ["done", "active", "todo"]],
    ["done", "arriving", ["done", "done", "active"]],
    ["done", "done", ["done", "done", "done"]],
  ])("for an account update that is %s and funds that are %s", (update, funds, steps) => {
    expect(queue(update, funds)).toEqual(steps)
  })

  it("keep the account's update open while the run that sends it waits", () => {
    expect(upgradeSteps([{ phase: "waiting", updates: true }])).toEqual(["active", "todo", "todo"])
  })

  it("start at the withdrawal for an account already updated", () => {
    expect(upgradeSteps([{ phase: "preparing", updates: false }])).toEqual([
      "done",
      "active",
      "todo",
    ])
  })
})
