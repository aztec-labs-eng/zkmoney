// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it, vi } from "vitest"
import { shortLinkFragments } from "../../../src/engine/paylinks/shortLinkFragments"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { fakeClock, flush } from "../taskTable"

describe("shortLinkFragments", () => {
  fakeClock()

  it("reads a link that isn't on chain yet every 5 s, and stops once its fragment is found", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    const answers = [undefined, "full"]
    let reads = 0
    const entry = shortLinkFragments(query, {}, async () => answers[reads++])(new Uint8Array(16))
    const off = entry.subscribe(() => {})
    await flush()
    expect(entry.get()).toMatchObject({ status: "ready", value: undefined })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(entry.get()).toMatchObject({ status: "ready", value: "full" })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toBe(2)
    off()
  })
})
