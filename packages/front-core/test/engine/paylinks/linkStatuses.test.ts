// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { expect, it, vi } from "vitest"
import { LINK_REREAD_MS, linkStatuses } from "../../../src/engine/paylinks/linkStatuses"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { fakeClock, flush } from "../taskTable"

fakeClock()

it("reads a link again with what the last read left, only while subscribed", async () => {
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const held: (number | undefined)[] = []
  const status = linkStatuses(query, {}, async (_fragment, last: number | undefined) => {
    held.push(last)
    return (last ?? 0) + 1
  })
  const off = status("frag").subscribe(() => {})
  await flush()
  await vi.advanceTimersByTimeAsync(LINK_REREAD_MS)
  expect(held).toEqual([undefined, 1])
  off()
  await vi.advanceTimersByTimeAsync(LINK_REREAD_MS * 3)
  expect(held).toHaveLength(2)
})
