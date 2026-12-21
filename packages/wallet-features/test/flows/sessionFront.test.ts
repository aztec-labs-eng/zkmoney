/** A session's SIPA broadcasts prove one at a time, after the user's own transaction. */
import { describe, expect, it } from "vitest"
import { createProver } from "@obsidion/front-core/headless"
import { broadcastGate } from "../../src/flows/broadcasts/broadcastGate"

describe("the session's broadcast gate", () => {
  it("defers an attempt, without starting it, while the user's own flow proves", async () => {
    const prover = createProver({ now: () => 0 })
    let release!: () => void
    const flow = prover.runUserFlow(() => new Promise<void>((resolve) => (release = resolve)))
    let started = false
    const sent = await broadcastGate(prover, () => 5_000).runExclusive(async () => {
      started = true
      return "0xhash"
    })
    release()
    await flow
    expect({ sent, started }).toEqual({ sent: { deferred: { until: 5_000 } }, started: false })
  })

  it("proves an attempt in the background once no flow of the user's runs", async () => {
    const prover = createProver({ now: () => 0 })
    const sent = await broadcastGate(prover, () => 5_000).runExclusive(async () => "0xhash")
    expect(sent).toBe("0xhash")
  })
})
