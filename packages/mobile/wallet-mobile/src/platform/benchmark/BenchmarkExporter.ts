// On-device benchmark persistence + local export (docs/plans/2026-06-03-001, U5).
//
// Stamps run provenance, writes the U1 md+JSON report to the app document
// directory via react-native-fs, and exports it LOCALLY only (RN Share sheet /
// expo-clipboard) — NO remote upload / HTTP POST. The artifact carries only
// U1's declared schema (timing scalars + provenance); see TxTimingBenchmark's
// privacy-gate-by-construction serializer.

import RNFS from "react-native-fs"
import * as Device from "expo-device"
import Constants from "expo-constants"
import * as Clipboard from "expo-clipboard"
import { Share } from "react-native"
import { serializeBenchmarkReport, serializeBenchmarkSample } from "@obsidion/front-core"
import type { BenchmarkProvenance, BenchmarkReport, BenchmarkSample } from "@obsidion/core/types"
import { IS_TEST_ACCOUNT } from "@/config"
import { logger } from "@obsidion/front-core"

/**
 * Assemble run provenance from the device + build context. Mobile-only fields
 * (`deviceModel`/`iosVersion`) come from `expo-device`; `commitSha` is read
 * from the Expo `extra.COMMIT_SHA` build value (benchmark builds inject it)
 * and OMITTED when absent. `soc` is not exposed by expo-device, so it is left
 * undefined (optional). `aztecVersion` / `oxideEnabled` are run inputs.
 */
export function buildBenchmarkProvenance(opts: {
  aztecVersion: string
  oxideEnabled: boolean
  timestampMs: number
}): BenchmarkProvenance {
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>
  const commitSha = typeof extra.COMMIT_SHA === "string" ? extra.COMMIT_SHA : undefined

  const provenance: BenchmarkProvenance = {
    buildMode: __DEV__ ? "debug" : "release",
    aztecVersion: opts.aztecVersion,
    oxideEnabled: opts.oxideEnabled,
    accountMode: IS_TEST_ACCOUNT ? "k256" : "passkey",
    timestampMs: opts.timestampMs,
  }
  if (Device.modelName) provenance.deviceModel = Device.modelName
  if (Device.osVersion) provenance.iosVersion = Device.osVersion
  if (commitSha) provenance.commitSha = commitSha
  return provenance
}

/** Absolute paths the report was written to. */
export interface BenchmarkExportPaths {
  mdPath: string
  jsonPath: string
}

/**
 * Serialize the report and write `.md` + `.json` to the app document directory.
 * Returns the absolute paths (also logged). Local-only: never touches the
 * network. Optionally opens the RN Share sheet over the md text.
 */
export async function writeAndExportBenchmarkReport(
  report: BenchmarkReport,
  opts: { share?: boolean } = {},
): Promise<BenchmarkExportPaths> {
  const { md, json } = serializeBenchmarkReport(report)
  const base = `${RNFS.DocumentDirectoryPath}/tx-timing-benchmark-${report.provenance.timestampMs}`
  const mdPath = `${base}.md`
  const jsonPath = `${base}.json`

  await RNFS.writeFile(mdPath, md, "utf8")
  await RNFS.writeFile(jsonPath, json, "utf8")
  logger.log(`[TxTimingBenchmark] report written:\n  ${mdPath}\n  ${jsonPath}`)

  if (opts.share) {
    // Local share sheet only — the md text, no file upload / network.
    await Share.share({ message: md, title: "Tx Timing Benchmark" })
  }

  return { mdPath, jsonPath }
}

/** Copy the JSON report to the clipboard — the lightweight local-export path. */
export async function copyBenchmarkReportToClipboard(report: BenchmarkReport): Promise<void> {
  const { json } = serializeBenchmarkReport(report)
  await Clipboard.setStringAsync(json)
}

/**
 * Write ONE finalized tx to its own md+JSON file under
 * `<Documents>/benchmark/<cold-?flow>/tx-<ts>.{md,json}` — foldered by tx type
 * (cold runs in their own `cold-<flow>` subfolder), a new file per tx. Pull the
 * whole `benchmark/` tree off-device via Xcode's container download. Local-only.
 */
export async function writeBenchmarkSampleFile(
  sample: BenchmarkSample,
  provenance: BenchmarkProvenance,
  nowMs: number,
): Promise<BenchmarkExportPaths> {
  const { md, json } = serializeBenchmarkSample(sample, provenance)
  const subfolder = `${sample.cold ? "cold-" : ""}${sample.flow}`
  const dir = `${RNFS.DocumentDirectoryPath}/benchmark/${subfolder}`
  // RNFS.mkdir creates intermediate dirs and is a no-op if the dir exists.
  await RNFS.mkdir(dir)

  const base = `${dir}/tx-${nowMs}`
  const mdPath = `${base}.md`
  const jsonPath = `${base}.json`
  await RNFS.writeFile(mdPath, md, "utf8")
  await RNFS.writeFile(jsonPath, json, "utf8")
  return { mdPath, jsonPath }
}

/**
 * POST one finalized tx to a LOCAL dev receiver on the Mac
 * (`scripts/benchmark-receiver.mjs`), which writes it straight into the repo's
 * `benchmark/<cold-?flow>/` folder — no container extraction. Local dev only
 * (LAN URL from env, behind the benchmark flag); the payload is scalar-only, so
 * this is a dev convenience, NOT telemetry. Throws on network/HTTP failure so
 * the caller can fall back to an on-device file write.
 */
export async function postBenchmarkSample(
  sample: BenchmarkSample,
  provenance: BenchmarkProvenance,
  url: string,
  nowMs: number,
): Promise<void> {
  const { md, json } = serializeBenchmarkSample(sample, provenance)
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ flow: sample.flow, cold: sample.cold, ts: nowMs, md, json }),
  })
  if (!res.ok) throw new Error(`benchmark POST failed: HTTP ${res.status}`)
}
