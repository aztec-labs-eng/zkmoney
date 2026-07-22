// Ambient per-tx benchmark recorder wiring (docs/plans/2026-06-03-001, U7).
//
// Started once at app boot. No-op unless EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH
// is set. When on, every real tx (send/withdraw/paylink create/claim/refund)
// appends to a growing md+JSON report in the app document dir, and a compact
// per-tx line is logged to the Metro console.

import { BenchmarkRecorder } from "@obsidion/front-core"
import { readTimingBenchFlag } from "@obsidion/sdk"
import { BENCHMARK_POST_URL } from "@/config"
import {
  buildBenchmarkProvenance,
  postBenchmarkSample,
  writeBenchmarkSampleFile,
} from "./BenchmarkExporter"
import { logger } from "@/utils/logger"

// Pinned Aztec SDK version (see repo CLAUDE.md). Stamped into the report
// provenance; bump alongside the SDK version for v5 before/after captures.
const AZTEC_SDK_VERSION = "5.0.0-nightly.20260701"

let recorder: BenchmarkRecorder | undefined

/**
 * Start ambient per-tx benchmark recording. Idempotent and flag-gated — a
 * no-op when the timing-bench flag is off, so it is safe to call
 * unconditionally at boot. The hard release guard in `config.ts` already
 * prevents the flag shipping active in a non-benchmark production build.
 */
export function startBenchmarkRecorder(): void {
  if (!readTimingBenchFlag() || recorder) return

  const provenance = buildBenchmarkProvenance({
    aztecVersion: AZTEC_SDK_VERSION,
    oxideEnabled: true,
    timestampMs: Date.now(),
  })

  // URL of the Mac receiver (scripts/benchmark-receiver.mjs). Set in .env as
  // `http://localhost:7331`; config.ts pipes it through `toDeviceUrl` so on a
  // physical device it resolves to the dev machine's LAN IP via the shared
  // EXPO_PUBLIC_DEV_MACHINE_IP — same rewrite as every other local server. When
  // set, each tx is POSTed there (lands in the repo benchmark/ folder); on
  // failure or when unset, we fall back to an on-device file.
  const postUrl = BENCHMARK_POST_URL

  recorder = new BenchmarkRecorder({
    provenance,
    // One result per tx, foldered by `<cold-?flow>`: POSTed to the Mac receiver
    // (→ repo benchmark/) if a URL is set, else written under <Documents>/benchmark/.
    persist: async (sample) => {
      const ph = sample.phases
      const label = `${sample.cold ? "cold-" : ""}${sample.flow}`
      const summary =
        `[TxTimingBenchmark] ${label} total=${sample.total.toFixed(0)}ms ` +
        `sim=${ph.simulation.toFixed(0)} enclave=${ph.enclave.toFixed(0)} ` +
        `sync=${ph.sync.toFixed(0)} userWitgen=${ph.userWitgen.toFixed(0)} ` +
        `kernelWitgen=${ph.kernelWitgen.toFixed(0)} proving=${ph.proving.toFixed(0)} ` +
        `[${sample.status}]`
      const now = Date.now()

      if (postUrl) {
        try {
          await postBenchmarkSample(sample, provenance, postUrl, now)
          logger.log(`${summary} → POSTed to ${postUrl}`)
          return
        } catch (err) {
          logger.warn(
            `[TxTimingBenchmark] POST to ${postUrl} failed (${String(
              err,
            )}); writing on-device file`,
          )
        }
      }
      const { mdPath } = await writeBenchmarkSampleFile(sample, provenance, now)
      logger.log(`${summary} → ${mdPath}`)
    },
  })
  recorder.start()
  logger.log(
    `[TxTimingBenchmark] ambient per-tx recorder started${postUrl ? ` (POST → ${postUrl})` : ""}`,
  )
}
