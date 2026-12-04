// @vitest-environment node
/** The page's checkpointed tip: each read loads it again, and reads at once share one load. */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it } from "vitest"
import { checkpointedTip } from "../../../src/engine/page/checkpointedTip"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

describe("checkpointedTip", () => {
  it("reads the node's checkpointed block again on every read, once for reads made together", async () => {
    const tags: (string | undefined)[] = []
    let tip = 7
    const node = {
      getBlockNumber: async (tag?: string) => {
        tags.push(tag)
        return tip
      },
    }
    const pace = createPace({ signalled: true })
    const query = queries({ pace, visible: memoryStore(true).readonly, now: () => 0 })
    const entry = checkpointedTip(query, fixed("wallet", { node: node as unknown as AztecNode }))
    expect(await Promise.all([entry.read(), entry.read()])).toEqual([7, 7])
    tip = 8
    expect(await entry.read()).toBe(8)
    expect(tags).toEqual(["checkpointed", "checkpointed"])
  })
})
