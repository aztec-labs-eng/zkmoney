/**
 * U2 — per-op benchmark registry.
 *
 * Pins: order-independent auto-finalize when both legs report; finalize math
 * (simulation = simTee+simPreProve, total = Σ headline phases); incomplete
 * status when the prove leg's stats were missing; partial-leak guard (abandon
 * surfaces a single-leg orphan as incomplete, no false finalize / no leak).
 */
import { describe, it, expect, beforeEach } from "vitest"
import type { BenchmarkSample } from "@obsidion/core/types"
import {
  benchmarkRegistry,
  type ProveLegContribution,
  type TeeLegContribution,
} from "./benchmarkRegistry.js"

const TEE: TeeLegContribution = { flow: "send", simTee: 3, enclave: 8 }
const PROVE: ProveLegContribution = {
  flow: "send",
  simPreProve: 5,
  sync: 12,
  userWitgen: 40,
  kernelWitgen: 60,
  proving: 200,
  unaccounted: 2,
  incomplete: false,
}

function collect(): BenchmarkSample[] {
  const out: BenchmarkSample[] = []
  benchmarkRegistry.setSampleSink((s) => out.push(s))
  return out
}

describe("benchmarkRegistry", () => {
  beforeEach(() => {
    benchmarkRegistry.setSampleSink(undefined)
  })

  it("auto-finalizes when TEE leg arrives before prove leg", () => {
    const out = collect()
    benchmarkRegistry.contributeTee("op1", TEE)
    expect(out).toHaveLength(0) // one leg → no finalize yet
    benchmarkRegistry.contributeProve("op1", PROVE)
    expect(out).toHaveLength(1)
    const s = out[0]!
    expect(s.status).toBe("ok")
    expect(s.flow).toBe("send")
    expect(s.phases.simTee).toBe(3)
    expect(s.phases.simPreProve).toBe(5)
    expect(s.phases.simulation).toBe(8) // 3 + 5
    expect(s.phases.enclave).toBe(8)
    expect(s.phases.sync).toBe(12)
    expect(s.phases.userWitgen).toBe(40)
    expect(s.phases.kernelWitgen).toBe(60)
    expect(s.phases.proving).toBe(200)
    expect(s.total).toBe(8 + 8 + 12 + 40 + 60 + 200) // 328
    expect(s.unaccounted).toBe(2)
  })

  it("auto-finalizes when prove leg arrives before TEE leg (order-independent)", () => {
    const out = collect()
    benchmarkRegistry.contributeProve("op2", { ...PROVE, flow: "withdraw" })
    expect(out).toHaveLength(0)
    benchmarkRegistry.contributeTee("op2", { ...TEE, flow: "withdraw" })
    expect(out).toHaveLength(1)
    expect(out[0]!.flow).toBe("withdraw")
    expect(out[0]!.status).toBe("ok")
  })

  it("finalizes as incomplete when the prove leg flagged missing stats", () => {
    const out = collect()
    benchmarkRegistry.contributeTee("op3", TEE)
    benchmarkRegistry.contributeProve("op3", { ...PROVE, incomplete: true })
    expect(out).toHaveLength(1)
    expect(out[0]!.status).toBe("incomplete")
  })

  it("does not cross-contaminate distinct operationIds", () => {
    const out = collect()
    benchmarkRegistry.contributeTee("opA", { ...TEE, simTee: 1 })
    benchmarkRegistry.contributeTee("opB", { ...TEE, simTee: 99 })
    benchmarkRegistry.contributeProve("opA", PROVE)
    expect(out).toHaveLength(1)
    expect(out[0]!.phases.simTee).toBe(1) // opA, not opB's 99
  })

  it("abandon surfaces a TEE-only orphan as incomplete (no leak, no false finalize)", () => {
    const out = collect()
    benchmarkRegistry.contributeTee("orphanTee", TEE)
    benchmarkRegistry.abandon("orphanTee")
    expect(out).toHaveLength(1)
    expect(out[0]!.status).toBe("incomplete")
    expect(out[0]!.flow).toBe("send")
    // A second abandon is a no-op (entry already evicted) — no leak.
    benchmarkRegistry.abandon("orphanTee")
    expect(out).toHaveLength(1)
  })

  it("abandon surfaces a prove-only orphan as incomplete", () => {
    const out = collect()
    benchmarkRegistry.contributeProve("orphanProve", PROVE)
    benchmarkRegistry.abandon("orphanProve")
    expect(out).toHaveLength(1)
    expect(out[0]!.status).toBe("incomplete")
  })

  it("abandon after a successful finalize is a no-op (entry already gone)", () => {
    const out = collect()
    benchmarkRegistry.contributeTee("done", TEE)
    benchmarkRegistry.contributeProve("done", PROVE)
    expect(out).toHaveLength(1)
    benchmarkRegistry.abandon("done")
    expect(out).toHaveLength(1) // no spurious second sample
  })
})
