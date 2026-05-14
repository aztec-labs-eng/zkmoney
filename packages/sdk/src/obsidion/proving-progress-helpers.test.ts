import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ProvingStage, provingProgress, type ProvingProgressEvent } from "@obsidion/proving-progress"
import { PerfBucketAccumulator, proveTxWithProgress, readPerfLogFlag } from "./proving-progress-helpers.js"

beforeEach(() => {
  provingProgress.removeAllListeners()
  delete process.env.OBSIDION_PROVE_TX_PERF_LOGS
  delete process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS
})

afterEach(() => {
  provingProgress.removeAllListeners()
  delete process.env.OBSIDION_PROVE_TX_PERF_LOGS
  delete process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS
})

describe("proveTxWithProgress", () => {
  it("emits stage-start('simulating') exactly once before pxe.proveTx", async () => {
    const events: ProvingProgressEvent[] = []
    provingProgress.on("stage-start", (e: ProvingProgressEvent) => events.push(e))

    let proveTxCalled = false
    let emitsAtProveTxEntry = 0
    const stubPxe = {
      async proveTx() {
        proveTxCalled = true
        emitsAtProveTxEntry = events.length
        return { stub: true } as any
      },
    }

    await proveTxWithProgress(stubPxe, {} as any, { scopes: [] })
    expect(proveTxCalled).toBe(true)
    expect(emitsAtProveTxEntry).toBe(1)
    expect(events[0]?.stage).toBe(ProvingStage.Simulating)
  })

  it("propagates errors from pxe.proveTx without swallowing", async () => {
    const stubPxe = {
      async proveTx() {
        throw new Error("simulation reverted")
      },
    }
    await expect(proveTxWithProgress(stubPxe, {} as any, { scopes: [] })).rejects.toThrow("simulation reverted")
  })

  it("emits reset when pxe.proveTx fails so UI clears stranded stage state", async () => {
    let resetCount = 0
    provingProgress.on("reset", () => resetCount++)

    const stubPxe = {
      async proveTx() {
        throw new Error("circuit failed")
      },
    }
    await expect(proveTxWithProgress(stubPxe, {} as any, { scopes: [] })).rejects.toThrow("circuit failed")
    expect(resetCount).toBe(1)
  })
})

describe("PerfBucketAccumulator", () => {
  it("captures sim/witgen/prove durations from singleton events", () => {
    const acc = new PerfBucketAccumulator()
    acc.subscribe()

    provingProgress.emitStageStart(ProvingStage.Simulating)
    provingProgress.emitStageComplete(ProvingStage.Simulating)
    provingProgress.emitStageStart(ProvingStage.Witgen)
    provingProgress.emitStageComplete(ProvingStage.Witgen)
    provingProgress.emitStageStart(ProvingStage.Proving)
    provingProgress.emitStageComplete(ProvingStage.Proving)

    const { sim, witgen, prove } = acc.snapshot()
    expect(typeof sim).toBe("number")
    expect(typeof witgen).toBe("number")
    expect(typeof prove).toBe("number")
    expect(sim).toBeGreaterThanOrEqual(0)
    expect(witgen).toBeGreaterThanOrEqual(0)
    expect(prove).toBeGreaterThanOrEqual(0)

    acc.unsubscribe()
  })

  it("returns 0 for stages that never completed", () => {
    const acc = new PerfBucketAccumulator()
    acc.subscribe()
    provingProgress.emitStageStart(ProvingStage.Simulating)
    // no complete fires
    const { sim, witgen, prove } = acc.snapshot()
    expect(sim).toBe(0)
    expect(witgen).toBe(0)
    expect(prove).toBe(0)
    acc.unsubscribe()
  })

  it("unsubscribe removes both listeners (no leak across calls)", () => {
    const startCount = provingProgress.listenerCount("stage-start")
    const completeCount = provingProgress.listenerCount("stage-complete")

    const acc = new PerfBucketAccumulator()
    acc.subscribe()
    expect(provingProgress.listenerCount("stage-start")).toBe(startCount + 1)
    expect(provingProgress.listenerCount("stage-complete")).toBe(completeCount + 1)

    acc.unsubscribe()
    expect(provingProgress.listenerCount("stage-start")).toBe(startCount)
    expect(provingProgress.listenerCount("stage-complete")).toBe(completeCount)
  })

  it("subscribe + unsubscribe twice is a no-op (stable handler refs)", () => {
    const startCount = provingProgress.listenerCount("stage-start")

    const acc = new PerfBucketAccumulator()
    acc.subscribe()
    acc.unsubscribe()
    acc.subscribe()
    acc.unsubscribe()

    expect(provingProgress.listenerCount("stage-start")).toBe(startCount)
  })
})

describe("readPerfLogFlag", () => {
  it("returns false by default", () => {
    expect(readPerfLogFlag()).toBe(false)
  })

  it("returns true when OBSIDION_PROVE_TX_PERF_LOGS=true", () => {
    process.env.OBSIDION_PROVE_TX_PERF_LOGS = "true"
    expect(readPerfLogFlag()).toBe(true)
  })

  it("returns true when EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS=true", () => {
    process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS = "true"
    expect(readPerfLogFlag()).toBe(true)
  })

  it("does not match arbitrary truthy values like 'TRUE' or '1'", () => {
    process.env.OBSIDION_PROVE_TX_PERF_LOGS = "1"
    expect(readPerfLogFlag()).toBe(false)
    process.env.OBSIDION_PROVE_TX_PERF_LOGS = "TRUE"
    expect(readPerfLogFlag()).toBe(false)
  })
})
