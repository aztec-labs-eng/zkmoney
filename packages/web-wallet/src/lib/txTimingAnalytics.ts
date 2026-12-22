import { benchmarkRegistry, setTimingBenchFlag } from "@obsidion/sdk"
import type { BenchmarkSample } from "@obsidion/core/types"
import type { Analytics, AnalyticsProps } from "./analytics"
import { provingDevice } from "./provingDevice"

export function txTimingProps(s: BenchmarkSample): AnalyticsProps {
  return {
    flow: s.flow,
    status: s.status,
    notes_used: s.notesUsed,
    sync_ms: Math.round(s.phases.sync),
    simulation_ms: Math.round(s.phases.simulation),
    enclave_ms: Math.round(s.phases.enclave),
    user_witgen_ms: Math.round(s.phases.userWitgen),
    kernel_witgen_ms: Math.round(s.phases.kernelWitgen),
    proving_ms: Math.round(s.phases.proving),
    total_ms: Math.round(s.total),
  }
}

export function wireTxTimingAnalytics(analytics: Analytics): void {
  setTimingBenchFlag(analytics.enabled)
  benchmarkRegistry.setSampleSink((s) =>
    analytics.fireEvent("tx_timing", { ...txTimingProps(s), ...provingDevice() }),
  )
}
