// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import { replayMoves } from "../../../src/core/services/moves/replayMoves"
import { settleMoves } from "../../../src/core/services/moves/settleMoves"
import { openDatabase } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import type { Milestone } from "../../../src/engine/milestones"
import { startRuntime, type Runtime } from "../../../src/engine/runtime"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"
import { SKY_HOLDING } from "./fixtures"
import { moveWorld, runRoute, type MoveWorld } from "./moveWorld"

const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

function run(world: MoveWorld, marked: Milestone[]) {
  const ports = fixed("ports", world.ports)
  const milestones = { mark: (m: Milestone) => void marked.push(m) }
  const settle = settleMoves({ ...world.deps, refreshBalance: async () => undefined, ports })
  const replay = replayMoves({ ...world.deps, ports, milestones, settle })
  const runtime = startRuntime([replay, settle], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  return { runtime, settle }
}

describe("the moves' tasks", () => {
  it("replay a fresh device's moves, mark them replayed, and settle what they rebuilt", async () => {
    const first = await moveWorld()
    const made = await first.service.add(SKY_HOLDING.id, 100n, "op-1")
    await runRoute(first, made, { assets: 97n, deposit: 90n })
    const fresh = await moveWorld({ l1: first.l1, account: first.account })
    const marked: Milestone[] = []

    const { runtime, settle } = run(fresh, marked)
    await vi.waitFor(() => expect(marked).toEqual(["movesReplayed"]))
    await runtime.wake(settle)
    const [move] = (await fresh.moves.view.get()).records
    expect(move?.phase).toBe("claimed")
  })

  it("replay a burn the node indexed late on the backoff, after marking the milestone", async () => {
    vi.useFakeTimers()
    try {
      const first = await moveWorld()
      const made = await first.service.add(SKY_HOLDING.id, 100n, "op-1")
      const hash = (await first.withdrawals.get(made.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
      first.l1.unread.add(hash)
      const fresh = await moveWorld({ l1: first.l1, account: first.account })
      const marked: Milestone[] = []

      run(fresh, marked)
      await vi.waitFor(() => expect(marked).toEqual(["movesReplayed"]))
      expect((await fresh.moves.view.get()).records).toEqual([])
      first.l1.unread.delete(hash)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      const [move] = (await fresh.moves.view.get()).records
      expect(move?.nonce).toBe(made.nonce)
    } finally {
      vi.useRealTimers()
    }
  })
})
