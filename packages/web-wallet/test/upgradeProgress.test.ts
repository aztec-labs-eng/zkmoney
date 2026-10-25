import { describe, expect, it } from "vitest"
import type { MetadataMigrationPhase } from "@obsidion/front-core"
import { queueProgress } from "../src/features/cutover/upgradeProgress"

const run = (phase: MetadataMigrationPhase) => ({ phase })

describe("the ring over a queued upgrade", () => {
  it("never moves back as the queue approves, proves and sends one run after the other", () => {
    const steps: [MetadataMigrationPhase[], number][] = [
      [["preparing", "preparing"], 0],
      [["preparing", "preparing"], 1],
      [["broadcasting", "preparing"], 2],
      [["broadcasting", "preparing"], 3],
      [["broadcasting", "broadcasting"], 3],
      [["subscribing", "broadcasting"], 3],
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
    expect(percents).toEqual([1, 11, 21, 31, 33, 47, 52, 59, 68, 78, 85])
  })

  it("shows the upgrade's approvals while a run has yet to approve", () => {
    expect(queueProgress([run("arriving"), null], { approved: 1, total: 3 }).percent).toBe(11)
  })
})
